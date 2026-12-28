import { faker } from '@faker-js/faker';
import { EntityManager, MikroORM } from '@mikro-orm/core';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigTestModule } from '../../../../../test/utils/config-test.module.js';
import { createMock, type DeepMocked } from '../../../../../test/utils/createMock.js';
import { DatabaseTestModule } from '../../../../../test/utils/database-test.module.js';
import { DoFactory } from '../../../../../test/utils/do-factory.js';
import { LoggingTestModule } from '../../../../../test/utils/logging-test.module.js';
import { createAndPersistServiceProvider } from '../../../../../test/utils/service-provider-test-helper.js';
import { DomainError } from '../../../../shared/error/domain.error.js';
import { RolleUpdatedEvent } from '../../../../shared/events/rolle-updated.event.js';
import { generatePassword } from '../../../../shared/util/password-generator.js';
import { Ok } from '../../../../shared/util/result.js';
import { EmailResolverService } from '../../../email-resolver/domain/email-resolver.service.js';
import { KeycloakUserService } from '../../../keycloak-administration/index.js';
import { UserLockRepository } from '../../../keycloak-administration/repository/user-lock.repository.js';
import { OrganisationsTyp } from '../../../organisation/domain/organisation.enums.js';
import { type Organisation } from '../../../organisation/domain/organisation.js';
import { OrganisationModule } from '../../../organisation/organisation.module.js';
import { OrganisationRepository } from '../../../organisation/persistence/organisation.repository.js';
import { PersonFactory } from '../../../person/domain/person.factory.js';
import { type Person } from '../../../person/domain/person.js';
import { UsernameGeneratorService } from '../../../person/domain/username-generator.service.js';
import { EntityAggregateMapper } from '../../../person/mapper/entity-aggregate.mapper.js';
import { OxUserBlacklistRepo } from '../../../person/persistence/ox-user-blacklist.repo.js';
import { PersonRepository } from '../../../person/persistence/person.repository.js';
import { PersonenkontextFactory } from '../../../personenkontext/domain/personenkontext.factory.js';
import { type Personenkontext } from '../../../personenkontext/domain/personenkontext.js';
import { DBiamPersonenkontextRepo } from '../../../personenkontext/persistence/dbiam-personenkontext.repo.js';
import { DBiamPersonenkontextRepoInternal } from '../../../personenkontext/persistence/internal-dbiam-personenkontext.repo.js';
import { RollenArt } from '../../../rolle/domain/rolle.enums.js';
import { RolleFactory } from '../../../rolle/domain/rolle.factory.js';
import { type Rolle } from '../../../rolle/domain/rolle.js';
import { RolleRepo } from '../../../rolle/repo/rolle.repo.js';
import { type ServiceProvider } from '../../../service-provider/domain/service-provider.js';
import { ServiceProviderModule } from '../../../service-provider/service-provider.module.js';
import { SchulconnexPushAdapter } from '../adapter/domain/schulconnex-push.adapter.js';
import { SchulconnexPushRegistryRepo } from '../persistence/schulconnex-push-registry.repo.js';
import { SchulconnexPushHandler } from './schulconnex-push-handler.js';
import { SchulconnexPushRegistry } from './schulconnex-push-registry.js';
import { InternalRollenerweiterungRepo } from '../../../rolle/repo/internal-rollenerweiterung.repo.js';
import { RollenerweiterungFactory } from '../../../rolle/domain/rollenerweiterung.factory.js';

describe('SchulconnexPushHandler integration', () => {
    let module: TestingModule;
    let sut: SchulconnexPushHandler;
    let orm: MikroORM;
    let em: EntityManager;

    let personFactory: PersonFactory;
    let personRepo: PersonRepository;
    let rolleRepo: RolleRepo;
    let rollenerweiterungRepo: InternalRollenerweiterungRepo;
    let organisationRepository: OrganisationRepository;
    let personenkontextRepoInternal: DBiamPersonenkontextRepoInternal;

    let registryRepoMock: DeepMocked<SchulconnexPushRegistryRepo>;
    let adapterMock: DeepMocked<SchulconnexPushAdapter>;
    let userLockRepoMock: DeepMocked<UserLockRepository>;
    let emailResolverServiceMock: DeepMocked<EmailResolverService>;
    let keycloakUserServiceMock: DeepMocked<KeycloakUserService>;

    let registry: SchulconnexPushRegistry<true>;

    beforeAll(async (): Promise<void> => {
        registryRepoMock = createMock<SchulconnexPushRegistryRepo>(SchulconnexPushRegistryRepo);
        adapterMock = createMock<SchulconnexPushAdapter>(SchulconnexPushAdapter);
        userLockRepoMock = createMock<UserLockRepository>(UserLockRepository);
        emailResolverServiceMock = createMock<EmailResolverService>(EmailResolverService);
        keycloakUserServiceMock = createMock<KeycloakUserService>(KeycloakUserService);

        userLockRepoMock.findByPersonId = vi.fn();
        emailResolverServiceMock.findEmailsBySpshPersons = vi.fn();

        module = await Test.createTestingModule({
            imports: [
                ConfigTestModule,
                DatabaseTestModule.forRoot({ isDatabaseRequired: true }),
                OrganisationModule,
                LoggingTestModule,
                ServiceProviderModule,
            ],
            providers: [
                SchulconnexPushHandler,
                DBiamPersonenkontextRepo,
                DBiamPersonenkontextRepoInternal,
                PersonFactory,
                PersonRepository,
                UsernameGeneratorService,
                OxUserBlacklistRepo,
                RolleFactory,
                RolleRepo,
                InternalRollenerweiterungRepo,
                RollenerweiterungFactory,
                PersonenkontextFactory,
                EntityAggregateMapper,
                {
                    provide: SchulconnexPushRegistryRepo,
                    useValue: registryRepoMock,
                },
                {
                    provide: SchulconnexPushAdapter,
                    useValue: adapterMock,
                },
                {
                    provide: UserLockRepository,
                    useValue: userLockRepoMock,
                },
                {
                    provide: EmailResolverService,
                    useValue: emailResolverServiceMock,
                },
                {
                    provide: KeycloakUserService,
                    useValue: keycloakUserServiceMock,
                },
            ],
        })
            .overrideProvider(UserLockRepository)
            .useValue(userLockRepoMock)
            .overrideProvider(EmailResolverService)
            .useValue(emailResolverServiceMock)
            .overrideProvider(KeycloakUserService)
            .useValue(keycloakUserServiceMock)
            .compile();

        sut = module.get(SchulconnexPushHandler);
        orm = module.get(MikroORM);
        em = module.get(EntityManager);
        personFactory = module.get(PersonFactory);
        personRepo = module.get(PersonRepository);
        rolleRepo = module.get(RolleRepo);
        rollenerweiterungRepo = module.get(InternalRollenerweiterungRepo);
        organisationRepository = module.get(OrganisationRepository);
        personenkontextRepoInternal = module.get(DBiamPersonenkontextRepoInternal);

        await DatabaseTestModule.setupDatabase(orm);
    }, 10000000);

    afterAll(async (): Promise<void> => {
        await module.close();
    });

    beforeEach(async (): Promise<void> => {
        await DatabaseTestModule.clearDatabase(orm);
        vi.resetAllMocks();

        keycloakUserServiceMock.create.mockImplementation(
            (): Promise<Result<string, DomainError>> => Promise.resolve(Ok(faker.string.uuid())),
        );
        keycloakUserServiceMock.setPassword.mockResolvedValue(Ok(faker.string.alphanumeric(16)));

        registryRepoMock.findAll.mockResolvedValue([]);
        userLockRepoMock.findByPersonId.mockResolvedValue([]);
        emailResolverServiceMock.findEmailsBySpshPersons.mockResolvedValue(Ok(new Map()));
        adapterMock.upsertPerson.mockResolvedValue(Ok());
        adapterMock.upsertPersonenkontext.mockResolvedValue(Ok());
        adapterMock.deletePersonenkontext.mockResolvedValue(Ok());
        adapterMock.deletePerson.mockResolvedValue(Ok());
    });

    async function createPerson(): Promise<Person<true>> {
        const personResult: Person<false> | DomainError = await personFactory.createNew({
            vorname: 'Anna',
            familienname: 'Test',
            username: faker.internet.username(),
            password: generatePassword(),
        });

        if (personResult instanceof DomainError) {
            throw personResult;
        }

        const person: Person<true> | DomainError = await personRepo.create(personResult);

        if (person instanceof DomainError) {
            throw person;
        }

        return person;
    }

    async function createRolle(serviceProviderIds: string[]): Promise<Rolle<true>> {
        const rolle: Rolle<false> = DoFactory.createRolle(false, {
            rollenart: RollenArt.LEHR,
            serviceProviderIds,
        });

        const result: Rolle<true> | DomainError = await rolleRepo.save(rolle);

        if (result instanceof DomainError) {
            throw result;
        }

        return result;
    }

    async function createOrganisation(): Promise<Organisation<true>> {
        return organisationRepository.save(
            DoFactory.createOrganisation(false, {
                typ: OrganisationsTyp.SCHULE,
                kennung: faker.string.numeric(7),
                name: 'Testschule',
            }),
        );
    }

    async function createKontext(
        person: Person<true>,
        rolle: Rolle<true>,
        organisation: Organisation<true>,
    ): Promise<Personenkontext<true>> {
        const kontext: Personenkontext<false> = DoFactory.createPersonenkontext(false, {
            personId: person.id,
            rolleId: rolle.id,
            organisationId: organisation.id,
        });

        return personenkontextRepoInternal.save(kontext);
    }

    function createRolleUpdatedEvent(
        rolle: Rolle<true>,
        oldServiceProviderIds: string[],
        newServiceProviderIds: string[],
    ): RolleUpdatedEvent {
        return new RolleUpdatedEvent(
            rolle.id,
            rolle.rollenart,
            rolle.name,
            rolle.administeredBySchulstrukturknoten,
            rolle.merkmale,
            rolle.systemrechte,
            newServiceProviderIds,
            rolle.name,
            rolle.administeredBySchulstrukturknoten,
            rolle.merkmale,
            rolle.systemrechte,
            oldServiceProviderIds,
        );
    }

    async function createRegistry(): Promise<ServiceProvider<true>> {
        const serviceProvider: ServiceProvider<true> = await createAndPersistServiceProvider(em);

        registry = SchulconnexPushRegistry.construct(
            'registry-1',
            new Date(),
            new Date(),
            serviceProvider.id,
            'https://example.de',
            'https://oidc.example.de/token',
            'test-client-id',
            'EXAMPLE_PROVIDER',
        );

        registryRepoMock.findAll.mockResolvedValue([registry]);

        return serviceProvider;
    }

    describe('RolleUpdatedEvent - service provider added', () => {
        it('should create person before context when first relevant context is added', async (): Promise<void> => {
            const serviceProvider: ServiceProvider<true> = await createRegistry();
            const person: Person<true> = await createPerson();
            const rolle: Rolle<true> = await createRolle([serviceProvider.id]);
            const organisation: Organisation<true> = await createOrganisation();
            const kontext: Personenkontext<true> = await createKontext(person, rolle, organisation);
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle, [], [serviceProvider.id]);
            const pushOrder: string[] = [];

            adapterMock.upsertPerson.mockImplementation((): Promise<Result<void, DomainError>> => {
                pushOrder.push('person');
                return Promise.resolve(Ok());
            });
            adapterMock.upsertPersonenkontext.mockImplementation((): Promise<Result<void, DomainError>> => {
                pushOrder.push('kontext');
                return Promise.resolve(Ok());
            });

            em.clear();

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expect(result.ok).toBe(true);
            expect(adapterMock.upsertPerson).toHaveBeenCalledExactlyOnceWith(registry, {
                id: person.id,
                vorname: person.vorname,
                familienname: person.familienname,
            });
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                expect.objectContaining({
                    id: kontext.id,
                    personId: person.id,
                    rolleId: rolle.id,
                }),
            );
            expect(pushOrder).toEqual(['person', 'kontext']);
            expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
            expect(adapterMock.deletePerson).not.toHaveBeenCalled();
        });

        it('should only create context when person already has relevant contexts', async (): Promise<void> => {
            const serviceProvider: ServiceProvider<true> = await createRegistry();
            const person: Person<true> = await createPerson();
            const existingRolle: Rolle<true> = await createRolle([serviceProvider.id]);
            const updatedRolle: Rolle<true> = await createRolle([serviceProvider.id]);
            const organisationA: Organisation<true> = await createOrganisation();
            const organisationB: Organisation<true> = await createOrganisation();
            const existingKontext: Personenkontext<true> = await createKontext(person, existingRolle, organisationA);
            const newKontext: Personenkontext<true> = await createKontext(person, updatedRolle, organisationB);
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(updatedRolle, [], [serviceProvider.id]);

            em.clear();

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expect(result.ok).toBe(true);
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                expect.objectContaining({
                    id: newKontext.id,
                    personId: person.id,
                    rolleId: updatedRolle.id,
                }),
            );
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalledWith(
                registry,
                expect.objectContaining({ id: existingKontext.id }),
            );
            expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
            expect(adapterMock.deletePerson).not.toHaveBeenCalled();
        });

        it('should not push context already covered by rollenerweiterung', async (): Promise<void> => {
            const serviceProvider: ServiceProvider<true> = await createRegistry();
            const person: Person<true> = await createPerson();
            const rolle: Rolle<true> = await createRolle([serviceProvider.id]);
            const organisation: Organisation<true> = await createOrganisation();

            await rollenerweiterungRepo.create(
                DoFactory.createRollenerweiterung(false, {
                    rolleId: rolle.id,
                    organisationId: organisation.id,
                    serviceProviderId: serviceProvider.id,
                }),
            );

            await createKontext(person, rolle, organisation);

            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle, [], [serviceProvider.id]);

            em.clear();

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expect(result.ok).toBe(true);
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
            expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
            expect(adapterMock.deletePerson).not.toHaveBeenCalled();
        });
    });

    describe('RolleUpdatedEvent - service provider removed', () => {
        it('should delete context before person when last relevant context is removed', async (): Promise<void> => {
            const serviceProvider: ServiceProvider<true> = await createRegistry();
            const person: Person<true> = await createPerson();
            const rolle: Rolle<true> = await createRolle([]);
            const organisation: Organisation<true> = await createOrganisation();
            const kontext: Personenkontext<true> = await createKontext(person, rolle, organisation);
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle, [serviceProvider.id], []);
            const pushOrder: string[] = [];

            adapterMock.deletePersonenkontext.mockImplementation((): Promise<Result<void, DomainError>> => {
                pushOrder.push('delete-kontext');
                return Promise.resolve(Ok());
            });
            adapterMock.deletePerson.mockImplementation((): Promise<Result<void, DomainError>> => {
                pushOrder.push('delete-person');
                return Promise.resolve(Ok());
            });

            em.clear();

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expect(result.ok).toBe(true);
            expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(registry, person.id, kontext.id);
            expect(adapterMock.deletePerson).toHaveBeenCalledExactlyOnceWith(registry, person.id);
            expect(pushOrder).toEqual(['delete-kontext', 'delete-person']);
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should only delete affected context when other relevant contexts remain', async (): Promise<void> => {
            const serviceProvider: ServiceProvider<true> = await createRegistry();
            const person: Person<true> = await createPerson();
            const updatedRolle: Rolle<true> = await createRolle([]);
            const existingRolle: Rolle<true> = await createRolle([serviceProvider.id]);
            const organisationA: Organisation<true> = await createOrganisation();
            const organisationB: Organisation<true> = await createOrganisation();
            const removedKontext: Personenkontext<true> = await createKontext(person, updatedRolle, organisationA);
            const existingKontext: Personenkontext<true> = await createKontext(person, existingRolle, organisationB);
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(updatedRolle, [serviceProvider.id], []);

            em.clear();

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expect(result.ok).toBe(true);
            expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                person.id,
                removedKontext.id,
            );
            expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalledWith(registry, person.id, existingKontext.id);
            expect(adapterMock.deletePerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should not delete context still covered by rollenerweiterung', async (): Promise<void> => {
            const serviceProvider: ServiceProvider<true> = await createRegistry();
            const person: Person<true> = await createPerson();
            const rolle: Rolle<true> = await createRolle([]);
            const organisation: Organisation<true> = await createOrganisation();

            await rollenerweiterungRepo.create(
                DoFactory.createRollenerweiterung(false, {
                    rolleId: rolle.id,
                    organisationId: organisation.id,
                    serviceProviderId: serviceProvider.id,
                }),
            );

            await createKontext(person, rolle, organisation);

            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle, [serviceProvider.id], []);

            em.clear();

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expect(result.ok).toBe(true);
            expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
            expect(adapterMock.deletePerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });
    });
});
