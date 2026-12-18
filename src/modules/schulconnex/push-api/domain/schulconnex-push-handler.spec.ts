import { Test, type TestingModule } from '@nestjs/testing';
import {
    afterAll,
    assert,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    type Mock,
    type MockInstance,
    vi,
} from 'vitest';

import { faker } from '@faker-js/faker';
import { createMock, type DeepMocked } from '../../../../../test/utils/createMock.js';
import { DoFactory } from '../../../../../test/utils/do-factory.js';
import { DomainErrorMock } from '../../../../../test/utils/error.mock.js';
import {
    ConfigTestModule,
    DatabaseTestModule,
    expectErrResult,
    expectOkResult,
    LoggingTestModule,
} from '../../../../../test/utils/index.js';
import { ClassLogger } from '../../../../core/logging/class-logger.js';
import { type DomainError, SchulconnexPushError } from '../../../../shared/error/index.js';
import { EmailMicroserviceAddressChangedEvent } from '../../../../shared/events/email-microservice/email-microservice-address-changed.event.js';
import { KafkaPersonenkontextUpdatedEvent } from '../../../../shared/events/kafka-personenkontext-updated.event.js';
import { LocksForPersonChangedEvent } from '../../../../shared/events/locks-for-person-changed.event.js';
import { PersonRenamedEvent } from '../../../../shared/events/person-renamed-event.js';
import { type PersonenkontextEventKontextData } from '../../../../shared/events/personenkontext-event.types.js';
import { PersonenkontextUpdatedEvent } from '../../../../shared/events/personenkontext-updated.event.js';
import { type PersonenkontextID, type PersonID, type RolleID } from '../../../../shared/types/index.js';
import { Err, Ok } from '../../../../shared/util/result.js';
import { EmailResolverService } from '../../../email-resolver/domain/email-resolver.service.js';
import { EmailAddressStatus } from '../../../email/domain/email-address.js';
import { UserLock } from '../../../keycloak-administration/domain/user-lock.js';
import { UserLockRepository } from '../../../keycloak-administration/repository/user-lock.repository.js';
import { OrganisationsTyp } from '../../../organisation/domain/organisation.enums.js';
import { OrganisationRepository } from '../../../organisation/persistence/organisation.repository.js';
import { type PersonEmailResponse } from '../../../person/api/person-email-response.js';
import { PersonLockOccasion } from '../../../person/domain/person.enums.js';
import { type Person } from '../../../person/domain/person.js';
import {
    DBiamPersonenkontextRepo,
    type KontextWithOrgaAndRolle,
} from '../../../personenkontext/persistence/dbiam-personenkontext.repo.js';
import { RollenArt } from '../../../rolle/domain/rolle.enums.js';
import { type Rolle } from '../../../rolle/domain/rolle.js';
import { RolleRepo } from '../../../rolle/repo/rolle.repo.js';
import { SchulconnexPushAdapter } from '../adapter/domain/schulconnex-push.adapter.js';
import {
    type SchulconnexPushPersonDto,
    type SchulconnexPushPersonenkontextDto,
} from '../adapter/domain/schulconnex-push.dto.js';
import { SchulconnexPushRegistryRepo } from '../persistence/schulconnex-push-registry.repo.js';
import { SchulconnexPushHandler } from './schulconnex-push-handler.js';
import { SchulconnexPushRegistry } from './schulconnex-push-registry.js';
import { PersonRepository } from '../../../person/persistence/person.repository.js';
import { RolleUpdatedEvent } from '../../../../shared/events/rolle-updated.event.js';

function createRegistry(id: string, serviceProviderId: string = 'service-provider-1'): SchulconnexPushRegistry<true> {
    return SchulconnexPushRegistry.construct(
        id,
        new Date('2024-01-01T00:00:00.000Z'),
        new Date('2024-01-01T00:00:00.000Z'),
        serviceProviderId,
        `https://${id}.example.de`,
        ' ',
        ' ',
        ' ',
    );
}

function createKontext(
    id: PersonenkontextID,
    overrides: Partial<PersonenkontextEventKontextData> = {},
): PersonenkontextEventKontextData {
    return {
        id,
        rolleId: 'rolle-1',
        rolle: RollenArt.LEHR,
        orgaId: 'schule-1',
        orgaTyp: OrganisationsTyp.SCHULE,
        orgaKennung: '1234567',
        isItslearningOrga: false,
        serviceProviderExternalSystems: [],
        ...overrides,
    };
}

function createPersistedKontext(
    kontext: PersonenkontextEventKontextData,
    person: Person<true>,
    registry: SchulconnexPushRegistry<true>,
): KontextWithOrgaAndRolle {
    return {
        personenkontext: DoFactory.createPersonenkontext(true, {
            id: kontext.id,
            personId: person.id,
            organisationId: kontext.orgaId,
            rolleId: kontext.rolleId,
        }),
        organisation: DoFactory.createOrganisation(true, {
            id: kontext.orgaId,
            typ: kontext.orgaTyp,
            kennung: kontext.orgaKennung,
            name: 'Testschule',
        }),
        rolle: DoFactory.createRolle(true, {
            id: kontext.rolleId,
            rollenart: kontext.rolle,
            serviceProviderIds: [registry.serviceProviderId],
        }),
    };
}

function createPushPersonDto(person: Person<true>): SchulconnexPushPersonDto {
    return {
        id: person.id,
        vorname: person.vorname,
        familienname: person.familienname,
    };
}

function createPushKontextDto(
    kontext: KontextWithOrgaAndRolle,
    userLocks: UserLock[],
    email: Option<PersonEmailResponse>,
): SchulconnexPushPersonenkontextDto {
    return {
        id: kontext.personenkontext.id,
        personId: kontext.personenkontext.personId,
        rolleId: kontext.rolle.id,
        rolle: kontext.rolle.rollenart,
        organisation: {
            id: kontext.organisation.id,
            kennung: kontext.organisation.kennung,
            name: kontext.organisation.name,
            typ: kontext.organisation.typ,
        },
        userLocks,
        email,
    };
}

function createPersonRenamedEvent(person: Person<true>): PersonRenamedEvent {
    return new PersonRenamedEvent(
        person.id,
        person.vorname,
        person.familienname,
        person.username,
        faker.person.firstName(),
        faker.person.lastName(),
        faker.internet.username(),
    );
}

function createRolleUpdatedEvent(
    rolle: Rolle<true>,
    oldServiceProviderIds: string[] = [],
    newServiceProviderIds: string[] = rolle.serviceProviderIds,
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

function createPersonenkontextUpdateEvent(
    person: Person<true>,
    newKontexte: PersonenkontextEventKontextData[],
    removedKontexte: PersonenkontextEventKontextData[] = [],
    currentKontexte: PersonenkontextEventKontextData[] = newKontexte,
): PersonenkontextUpdatedEvent {
    return new PersonenkontextUpdatedEvent(
        {
            id: person.id,
            vorname: person.vorname,
            familienname: person.familienname,
            username: person.username,
        },
        newKontexte,
        removedKontexte,
        currentKontexte,
    );
}

function expectPushFailure(
    result: Result<void, DomainError>,
    event: PersonenkontextUpdatedEvent,
    errors: unknown[],
): void {
    expect(result).toHaveProperty('ok', false);
    expect(result).toHaveProperty('error', expect.any(SchulconnexPushError));
    expect(result).toHaveProperty('error.code', 'SCHULCONNEX_PUSH_ERROR');
    expect(result).toHaveProperty(
        'error.message',
        `[EventID: ${event.eventID}] Schulconnex push for person ${event.person.id} failed`,
    );
    expect(result).toHaveProperty('error.details', errors);
}

describe('SchulconnexPushHandler', () => {
    let module: TestingModule;
    let sut: SchulconnexPushHandler;
    let loggerMock: DeepMocked<ClassLogger>;
    let registryRepoMock: DeepMocked<SchulconnexPushRegistryRepo>;
    let rolleRepoMock: DeepMocked<RolleRepo>;
    let personRepoMock: DeepMocked<PersonRepository>;
    let organisationRepoMock: DeepMocked<OrganisationRepository>;
    let personenkontextRepoMock: DeepMocked<DBiamPersonenkontextRepo>;
    let userLockRepoMock: DeepMocked<UserLockRepository>;
    let emailResolverServiceMock: DeepMocked<EmailResolverService>;
    let adapterMock: DeepMocked<SchulconnexPushAdapter>;

    let registry: SchulconnexPushRegistry<true>;
    let person: Person<true>;
    let rolle: Rolle<true>;
    let userLocks: UserLock[];
    let email: PersonEmailResponse;
    let newKontext: PersonenkontextEventKontextData;
    let existingKontext: PersonenkontextEventKontextData;
    let removedKontext: PersonenkontextEventKontextData;
    let persistedKontext: KontextWithOrgaAndRolle;
    let expectedPushKontext: SchulconnexPushPersonenkontextDto;

    beforeAll(async () => {
        module = await Test.createTestingModule({
            imports: [LoggingTestModule, ConfigTestModule, DatabaseTestModule.forRoot()],
            providers: [
                SchulconnexPushHandler,
                {
                    provide: SchulconnexPushRegistryRepo,
                    useValue: createMock(SchulconnexPushRegistryRepo),
                },
                {
                    provide: RolleRepo,
                    useValue: createMock(RolleRepo),
                },
                {
                    provide: PersonRepository,
                    useValue: createMock(PersonRepository),
                },
                {
                    provide: OrganisationRepository,
                    useValue: createMock(OrganisationRepository),
                },
                {
                    provide: DBiamPersonenkontextRepo,
                    useValue: createMock(DBiamPersonenkontextRepo),
                },
                {
                    provide: UserLockRepository,
                    useValue: createMock(UserLockRepository),
                },
                {
                    provide: EmailResolverService,
                    useValue: createMock(EmailResolverService),
                },
                {
                    provide: SchulconnexPushAdapter,
                    useValue: createMock(SchulconnexPushAdapter),
                },
            ],
        }).compile();

        sut = module.get(SchulconnexPushHandler);
        loggerMock = module.get(ClassLogger);
        registryRepoMock = module.get(SchulconnexPushRegistryRepo);
        rolleRepoMock = module.get(RolleRepo);
        personRepoMock = module.get(PersonRepository);
        organisationRepoMock = module.get(OrganisationRepository);
        personenkontextRepoMock = module.get(DBiamPersonenkontextRepo);
        userLockRepoMock = module.get(UserLockRepository);
        emailResolverServiceMock = module.get(EmailResolverService);
        adapterMock = module.get(SchulconnexPushAdapter);
    });

    afterAll(async () => {
        await module.close();
    });

    beforeEach(() => {
        vi.resetAllMocks();

        registry = createRegistry('registry-1');

        person = DoFactory.createPerson(true, {
            id: 'person-1',
            vorname: 'Anna',
            familienname: 'Test',
            username: 'anna.test',
        });

        rolle = DoFactory.createRolle(true, {
            id: 'rolle-1',
            rollenart: RollenArt.LEHR,
            serviceProviderIds: [registry.serviceProviderId],
        });

        userLocks = [
            UserLock.construct(
                person.id,
                'admin',
                undefined,
                PersonLockOccasion.MANUELL_GESPERRT,
                new Date('2024-01-01T00:00:00.000Z'),
            ),
        ];

        email = {
            address: 'anna@example.org',
            status: EmailAddressStatus.ENABLED,
        };

        newKontext = createKontext('new-kontext');
        existingKontext = createKontext('existing-kontext');
        removedKontext = createKontext('removed-kontext');
        persistedKontext = createPersistedKontext(newKontext, person, registry);
        expectedPushKontext = createPushKontextDto(persistedKontext, userLocks, email);

        registryRepoMock.findAll.mockResolvedValue([registry]);
        rolleRepoMock.findByIds.mockResolvedValue(new Map([[rolle.id, rolle]]));
        organisationRepoMock.findByIds.mockResolvedValue(new Map([[newKontext.orgaId, persistedKontext.organisation]]));
        personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValue([persistedKontext]);
        userLockRepoMock.findByPersonId.mockResolvedValue(userLocks);
        emailResolverServiceMock.findEmailsBySpshPersons.mockResolvedValue(Ok(new Map([[person.id, email]])));
        emailResolverServiceMock.findEmailBySpshPerson.mockResolvedValue(undefined);
        adapterMock.upsertPerson.mockResolvedValue(Ok());
        adapterMock.upsertPersonenkontext.mockResolvedValue(Ok());
        adapterMock.deletePersonenkontext.mockResolvedValue(Ok());
        adapterMock.deletePerson.mockResolvedValue(Ok());

        personRepoMock.findById.mockResolvedValue(person);
        personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated.mockResolvedValue([person.id]);
        personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse.mockResolvedValue([
            persistedKontext.personenkontext,
        ]);
        personenkontextRepoMock.findKontextIdsByPersonAndServiceProviderErweiterung.mockResolvedValue(new Set());
    });

    describe('handleRolleUpdatedEvent - added', () => {
        it('should return without pushing when no service provider was added', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle, [registry.serviceProviderId]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectOkResult(result);
            expect(registryRepoMock.findAll).not.toHaveBeenCalled();
            expect(personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated).not.toHaveBeenCalled();
            expect(personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse).not.toHaveBeenCalled();
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should return without pushing when no relevant registry exists', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);

            registryRepoMock.findAll.mockResolvedValueOnce([createRegistry('registry-2', 'service-provider-2')]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectOkResult(result);
            expect(personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated).not.toHaveBeenCalled();
            expect(personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse).not.toHaveBeenCalled();
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should return without pushing when no persons are affected', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);

            personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated.mockResolvedValueOnce([]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectOkResult(result);
            expect(personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated).toHaveBeenCalledWith(
                rolle.id,
                100,
                undefined,
            );
            expect(personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse).not.toHaveBeenCalled();
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should create person before contexts when first relevant context is added', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);
            const pushOrder: string[] = [];

            adapterMock.upsertPerson.mockImplementationOnce((): Promise<Result<void, DomainError>> => {
                pushOrder.push('person');
                return Promise.resolve(Ok());
            });

            adapterMock.upsertPersonenkontext.mockImplementationOnce((): Promise<Result<void, DomainError>> => {
                pushOrder.push('kontext');
                return Promise.resolve(Ok());
            });

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectOkResult(result);
            expect(adapterMock.upsertPerson).toHaveBeenCalledExactlyOnceWith(registry, createPushPersonDto(person));
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(registry, expectedPushKontext);
            expect(pushOrder).toEqual(['person', 'kontext']);
        });

        it('should only create context when person already has relevant contexts', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);

            const existingPersistedKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                existingKontext,
                person,
                registry,
            );

            existingPersistedKontext.rolle = DoFactory.createRolle(true, {
                id: 'rolle-2',
                rollenart: RollenArt.LEHR,
                serviceProviderIds: [registry.serviceProviderId],
            });

            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValueOnce([
                persistedKontext,
                existingPersistedKontext,
            ]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectOkResult(result);
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(registry, expectedPushKontext);
        });

        it('should not push context already covered by rollenerweiterung', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);

            personenkontextRepoMock.findKontextIdsByPersonAndServiceProviderErweiterung.mockResolvedValueOnce(
                new Set<PersonenkontextID>([persistedKontext.personenkontext.id]),
            );

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectOkResult(result);
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should not push contexts belonging to a klasse', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);

            personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated.mockResolvedValueOnce([]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectOkResult(result);
            expect(personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse).not.toHaveBeenCalled();
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should not create contexts when person creation fails', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);
            const error: DomainError = new DomainErrorMock('Person upsert failed');

            adapterMock.upsertPerson.mockResolvedValueOnce(Err(error));

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectErrResult(result);
            expect(result.error).toEqual(
                new SchulconnexPushError(`[EventID: ${event.eventID}] Schulconnex push for rolle ${event.id} failed`, [
                    error,
                ]),
            );
            expect(adapterMock.upsertPerson).toHaveBeenCalledOnce();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should return error when context creation fails', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);
            const error: DomainError = new DomainErrorMock('Context upsert failed');

            adapterMock.upsertPersonenkontext.mockResolvedValueOnce(Err(error));

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectErrResult(result);
            expect(result.error).toEqual(
                new SchulconnexPushError(`[EventID: ${event.eventID}] Schulconnex push for rolle ${event.id} failed`, [
                    error,
                ]),
            );
            expect(adapterMock.upsertPerson).toHaveBeenCalledOnce();
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledOnce();
        });

        it('should return error when person cannot be found', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);

            personRepoMock.findById.mockResolvedValueOnce(undefined);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectErrResult(result);
            expect(result.error).toEqual(
                new SchulconnexPushError(`[EventID: ${event.eventID}] Schulconnex push for rolle ${event.id} failed`, [
                    new SchulconnexPushError(`Person ${person.id} not found`),
                ]),
            );
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should call keepAlive after push operations and processing the page', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);
            const keepAlive: Mock<() => void> = vi.fn();

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event, keepAlive);

            expectOkResult(result);
            expect(keepAlive).toHaveBeenCalledTimes(3);
        });

        it('should push all newly relevant contexts after creating person', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);

            const secondKontext: PersonenkontextEventKontextData = createKontext('new-kontext-2', {
                orgaId: 'schule-2',
                orgaKennung: '7654321',
            });

            const secondPersistedKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                secondKontext,
                person,
                registry,
            );

            personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse.mockResolvedValueOnce([
                persistedKontext.personenkontext,
                secondPersistedKontext.personenkontext,
            ]);

            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValueOnce([
                persistedKontext,
                secondPersistedKontext,
            ]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectOkResult(result);
            expect(adapterMock.upsertPerson).toHaveBeenCalledOnce();
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledTimes(2);
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledWith(
                registry,
                createPushKontextDto(persistedKontext, userLocks, email),
            );
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledWith(
                registry,
                createPushKontextDto(secondPersistedKontext, userLocks, email),
            );
        });

        it('should continue processing other persons when one person fails', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);

            const secondPerson: Person<true> = DoFactory.createPerson(true, {
                id: 'person-2',
                vorname: 'Max',
                familienname: 'Test',
            });

            const secondKontext: PersonenkontextEventKontextData = createKontext('kontext-2');

            const secondPersistedKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                secondKontext,
                secondPerson,
                registry,
            );

            const error: DomainError = new DomainErrorMock('Person upsert failed');

            personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated.mockResolvedValueOnce([
                person.id,
                secondPerson.id,
            ]);

            personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse.mockResolvedValueOnce([
                persistedKontext.personenkontext,
                secondPersistedKontext.personenkontext,
            ]);

            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockImplementation(
                (personId: PersonID): Promise<KontextWithOrgaAndRolle[]> =>
                    Promise.resolve(personId === person.id ? [persistedKontext] : [secondPersistedKontext]),
            );

            personRepoMock.findById.mockImplementation(
                (personId: PersonID): Promise<Option<Person<true>>> =>
                    Promise.resolve(personId === person.id ? person : secondPerson),
            );

            adapterMock.upsertPerson.mockResolvedValueOnce(Err(error)).mockResolvedValueOnce(Ok());

            emailResolverServiceMock.findEmailsBySpshPersons.mockImplementation(
                (personIds: PersonID[]): Promise<Result<Map<PersonID, PersonEmailResponse | undefined>, DomainError>> =>
                    Promise.resolve(
                        Ok(
                            new Map(
                                personIds.map((personId: PersonID): [PersonID, PersonEmailResponse] => [
                                    personId,
                                    email,
                                ]),
                            ),
                        ),
                    ),
            );

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectErrResult(result);
            expect(result.error).toEqual(
                new SchulconnexPushError(`[EventID: ${event.eventID}] Schulconnex push for rolle ${event.id} failed`, [
                    error,
                ]),
            );
            expect(adapterMock.upsertPerson).toHaveBeenCalledTimes(2);
            expect(adapterMock.upsertPerson).toHaveBeenCalledWith(registry, createPushPersonDto(secondPerson));
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledWith(
                registry,
                createPushKontextDto(secondPersistedKontext, userLocks, email),
            );
        });

        it('should continue processing other registries when one registry fails', async (): Promise<void> => {
            const secondRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-2', 'service-provider-2');

            const event: RolleUpdatedEvent = createRolleUpdatedEvent(
                rolle,
                [],
                [registry.serviceProviderId, secondRegistry.serviceProviderId],
            );

            const error: DomainError = new DomainErrorMock('Registry 1 failed');

            registryRepoMock.findAll.mockResolvedValueOnce([registry, secondRegistry]);

            adapterMock.upsertPerson.mockResolvedValueOnce(Err(error)).mockResolvedValueOnce(Ok());

            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValue([
                persistedKontext,
            ]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectErrResult(result);
            expect(result.error).toEqual(
                new SchulconnexPushError(`[EventID: ${event.eventID}] Schulconnex push for rolle ${event.id} failed`, [
                    error,
                ]),
            );
            expect(adapterMock.upsertPerson).toHaveBeenCalledTimes(2);
            expect(adapterMock.upsertPerson).toHaveBeenCalledWith(secondRegistry, createPushPersonDto(person));
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledWith(secondRegistry, expectedPushKontext);
        });

        it('should collect thrown errors and continue processing other registries', async (): Promise<void> => {
            const secondRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-2', 'service-provider-2');

            const event: RolleUpdatedEvent = createRolleUpdatedEvent(
                rolle,
                [],
                [registry.serviceProviderId, secondRegistry.serviceProviderId],
            );

            const error: Error = new Error('Unexpected adapter failure');

            registryRepoMock.findAll.mockResolvedValueOnce([registry, secondRegistry]);

            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValue([
                persistedKontext,
            ]);

            adapterMock.upsertPerson.mockRejectedValueOnce(error).mockResolvedValueOnce(Ok());

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectErrResult(result);
            expect(result.error).toEqual(
                new SchulconnexPushError(`[EventID: ${event.eventID}] Schulconnex push for rolle ${event.id} failed`, [
                    error,
                ]),
            );
            expect(adapterMock.upsertPerson).toHaveBeenCalledTimes(2);
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledWith(secondRegistry, expectedPushKontext);
            expect(loggerMock.logUnknownAsError).toHaveBeenCalledWith(
                `[EventID: ${event.eventID}] Schulconnex push for rolle ${event.id}: ` +
                    `Registry ${registry.id} failed for person ${person.id}`,
                error,
            );
        });

        it('should collect unexpected person processing errors', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);
            const error: Error = new Error('Unexpected person processing failure');

            const runExclusiveSpy: MockInstance<
                (
                    personId: PersonID,
                    operation: () => Promise<Result<void, DomainError>>,
                ) => Promise<Result<void, DomainError>>
            > = vi.spyOn(
                sut as unknown as {
                    runExclusiveForPerson: (
                        personId: PersonID,
                        operation: () => Promise<Result<void, DomainError>>,
                    ) => Promise<Result<void, DomainError>>;
                },
                'runExclusiveForPerson',
            );

            runExclusiveSpy.mockRejectedValueOnce(error);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectErrResult(result);
            expect(result.error).toEqual(
                new SchulconnexPushError(`[EventID: ${event.eventID}] Schulconnex push for rolle ${event.id} failed`, [
                    error,
                ]),
            );
            expect(loggerMock.logUnknownAsError).toHaveBeenCalledWith(
                `[EventID: ${event.eventID}] Schulconnex push for rolle ${event.id}: Processing failed for person ${person.id}`,
                error,
            );
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();

            runExclusiveSpy.mockRestore();
        });

        it('should stop pushing when resolving emails fails', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);
            const error: DomainError = new DomainErrorMock('Email resolution failed');

            emailResolverServiceMock.findEmailsBySpshPersons.mockResolvedValueOnce(Err(error));

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectErrResult(result);
            expect(result.error).toEqual(
                new SchulconnexPushError(`[EventID: ${event.eventID}] Schulconnex push for rolle ${event.id} failed`, [
                    error,
                ]),
            );
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });
    });

    describe('handleRolleUpdatedEvent - removed', () => {
        let removedEvent: RolleUpdatedEvent;

        beforeEach((): void => {
            removedEvent = createRolleUpdatedEvent(rolle, [registry.serviceProviderId], []);

            personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated.mockResolvedValue([person.id]);
            personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse.mockResolvedValue([
                persistedKontext.personenkontext,
            ]);
            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValue([]);
            adapterMock.deletePersonenkontext.mockResolvedValue(Ok());
            adapterMock.deletePerson.mockResolvedValue(Ok());
        });

        it('should delete context before person when last relevant context is removed', async (): Promise<void> => {
            const pushOrder: string[] = [];

            adapterMock.deletePersonenkontext.mockImplementationOnce((): Promise<Result<void, DomainError>> => {
                pushOrder.push('delete-context');
                return Promise.resolve(Ok());
            });

            adapterMock.deletePerson.mockImplementationOnce((): Promise<Result<void, DomainError>> => {
                pushOrder.push('delete-person');
                return Promise.resolve(Ok());
            });

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(removedEvent);

            expectOkResult(result);
            expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                person.id,
                persistedKontext.personenkontext.id,
            );
            expect(adapterMock.deletePerson).toHaveBeenCalledExactlyOnceWith(registry, person.id);
            expect(pushOrder).toEqual(['delete-context', 'delete-person']);
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should only delete affected context when other relevant contexts remain', async (): Promise<void> => {
            const otherKontext: PersonenkontextEventKontextData = createKontext('other-kontext', {
                rolleId: 'rolle-2',
            });

            const otherPersistedKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                otherKontext,
                person,
                registry,
            );

            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValueOnce([
                otherPersistedKontext,
            ]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(removedEvent);

            expectOkResult(result);
            expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                person.id,
                persistedKontext.personenkontext.id,
            );
            expect(adapterMock.deletePerson).not.toHaveBeenCalled();
        });

        it('should not delete context when rollenerweiterung keeps it relevant', async (): Promise<void> => {
            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValueOnce([
                persistedKontext,
            ]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(removedEvent);

            expectOkResult(result);
            expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
            expect(adapterMock.deletePerson).not.toHaveBeenCalled();
        });

        it('should delete all affected contexts before deleting person', async (): Promise<void> => {
            const secondKontext: PersonenkontextEventKontextData = createKontext('second-kontext', {
                orgaId: 'schule-2',
            });

            const secondPersistedKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                secondKontext,
                person,
                registry,
            );

            personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse.mockResolvedValueOnce([
                persistedKontext.personenkontext,
                secondPersistedKontext.personenkontext,
            ]);

            const pushOrder: string[] = [];

            adapterMock.deletePersonenkontext.mockImplementation(
                (
                    _registry: SchulconnexPushRegistry<true>,
                    _personId: PersonID,
                    kontextId: PersonenkontextID,
                ): Promise<Result<void, DomainError>> => {
                    pushOrder.push(`delete-context-${kontextId}`);
                    return Promise.resolve(Ok());
                },
            );

            adapterMock.deletePerson.mockImplementation((): Promise<Result<void, DomainError>> => {
                pushOrder.push('delete-person');
                return Promise.resolve(Ok());
            });

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(removedEvent);

            expectOkResult(result);
            expect(adapterMock.deletePersonenkontext).toHaveBeenCalledTimes(2);
            expect(adapterMock.deletePerson).toHaveBeenCalledOnce();
            expect(pushOrder).toEqual([
                `delete-context-${persistedKontext.personenkontext.id}`,
                `delete-context-${secondPersistedKontext.personenkontext.id}`,
                'delete-person',
            ]);
        });

        it('should not delete person when context deletion fails', async (): Promise<void> => {
            const error: DomainError = new DomainErrorMock('Context deletion failed');

            adapterMock.deletePersonenkontext.mockResolvedValueOnce(Err(error));

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(removedEvent);

            expectErrResult(result);
            expect(result.error).toEqual(
                new SchulconnexPushError(
                    `[EventID: ${removedEvent.eventID}] Schulconnex push for rolle ${removedEvent.id} failed`,
                    [error],
                ),
            );
            expect(adapterMock.deletePersonenkontext).toHaveBeenCalledOnce();
            expect(adapterMock.deletePerson).not.toHaveBeenCalled();
        });

        it('should return error when person deletion fails', async (): Promise<void> => {
            const error: DomainError = new DomainErrorMock('Person deletion failed');

            adapterMock.deletePerson.mockResolvedValueOnce(Err(error));

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(removedEvent);

            expectErrResult(result);
            expect(result.error).toEqual(
                new SchulconnexPushError(
                    `[EventID: ${removedEvent.eventID}] Schulconnex push for rolle ${removedEvent.id} failed`,
                    [error],
                ),
            );
            expect(adapterMock.deletePersonenkontext).toHaveBeenCalledOnce();
            expect(adapterMock.deletePerson).toHaveBeenCalledOnce();
        });

        it('should not delete anything when no affected contexts exist', async (): Promise<void> => {
            personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated.mockResolvedValueOnce([]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(removedEvent);

            expectOkResult(result);
            expect(personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse).not.toHaveBeenCalled();
            expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
            expect(adapterMock.deletePerson).not.toHaveBeenCalled();
        });

        it('should not delete contexts that remain relevant', async (): Promise<void> => {
            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValueOnce([
                persistedKontext,
            ]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(removedEvent);

            expectOkResult(result);
            expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
            expect(adapterMock.deletePerson).not.toHaveBeenCalled();
        });

        it('should call keepAlive after deleting context, person and processing the page', async (): Promise<void> => {
            const keepAlive: Mock<() => void> = vi.fn();

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(removedEvent, keepAlive);

            expectOkResult(result);
            expect(keepAlive).toHaveBeenCalledTimes(3);
        });

        it('should not process class contexts', async (): Promise<void> => {
            personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated.mockResolvedValueOnce([]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(removedEvent);

            expectOkResult(result);
            expect(personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse).not.toHaveBeenCalled();
            expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
            expect(adapterMock.deletePerson).not.toHaveBeenCalled();
        });
    });

    describe('handleRolleUpdatedEvent - pagination', () => {
        it('should load the next page using the last person ID as cursor', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);

            const firstPagePersonIds: PersonID[] = Array.from(
                { length: 100 },
                (_value: unknown, index: number): PersonID => `person-${String(index + 1).padStart(3, '0')}`,
            );

            const secondPagePersonIds: PersonID[] = ['person-101'];

            personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated
                .mockResolvedValueOnce(firstPagePersonIds)
                .mockResolvedValueOnce(secondPagePersonIds);

            personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse.mockResolvedValue([]);
            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValue([]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectOkResult(result);
            expect(personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated).toHaveBeenCalledTimes(2);
            expect(personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated).toHaveBeenNthCalledWith(
                1,
                event.id,
                100,
                undefined,
            );
            expect(personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated).toHaveBeenNthCalledWith(
                2,
                event.id,
                100,
                'person-100',
            );
            expect(personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse).toHaveBeenCalledTimes(2);
            expect(personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse).toHaveBeenNthCalledWith(
                1,
                event.id,
                firstPagePersonIds,
            );
            expect(personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse).toHaveBeenNthCalledWith(
                2,
                event.id,
                secondPagePersonIds,
            );
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should stop pagination when no persons are returned', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);

            personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated.mockResolvedValueOnce([]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectOkResult(result);
            expect(personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated).toHaveBeenCalledOnce();
            expect(personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse).not.toHaveBeenCalled();
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should stop pagination when the page contains fewer persons than the batch size', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);

            personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated.mockResolvedValueOnce([person.id]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectOkResult(result);
            expect(personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated).toHaveBeenCalledOnce();
            expect(personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse).toHaveBeenCalledExactlyOnceWith(
                event.id,
                [person.id],
            );
            expect(adapterMock.upsertPerson).toHaveBeenCalledOnce();
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledOnce();
        });

        it('should call keepAlive after processing each page', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);
            const keepAlive: Mock<() => void> = vi.fn();

            const firstPagePersonIds: PersonID[] = Array.from(
                { length: 100 },
                (_value: unknown, index: number): PersonID => `person-${String(index + 1).padStart(3, '0')}`,
            );

            personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated
                .mockResolvedValueOnce(firstPagePersonIds)
                .mockResolvedValueOnce([person.id]);

            personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse.mockResolvedValue([]);
            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValue([]);

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event, keepAlive);

            expectOkResult(result);
            expect(personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated).toHaveBeenCalledTimes(2);
            expect(keepAlive).toHaveBeenCalledTimes(2);
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should continue processing the next page when a push fails', async (): Promise<void> => {
            const event: RolleUpdatedEvent = createRolleUpdatedEvent(rolle);

            const firstPagePersonIds: PersonID[] = Array.from(
                { length: 100 },
                (_value: unknown, index: number): PersonID => `person-${String(index + 1).padStart(3, '0')}`,
            );

            const secondPerson: Person<true> = DoFactory.createPerson(true, {
                id: 'person-101',
                vorname: 'Max',
                familienname: 'Test',
            });

            const firstKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                createKontext('first-page-kontext'),
                DoFactory.createPerson(true, { id: firstPagePersonIds[0] }),
                registry,
            );

            const secondKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                createKontext('second-page-kontext'),
                secondPerson,
                registry,
            );

            const error: DomainError = new DomainErrorMock('First page push failed');

            personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated
                .mockResolvedValueOnce(firstPagePersonIds)
                .mockResolvedValueOnce([secondPerson.id]);

            personenkontextRepoMock.findByRolleAndPersonIdsWithoutKlasse
                .mockResolvedValueOnce([firstKontext.personenkontext])
                .mockResolvedValueOnce([secondKontext.personenkontext]);

            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockImplementation(
                (personId: PersonID): Promise<KontextWithOrgaAndRolle[]> => {
                    if (personId === firstPagePersonIds[0]) {
                        return Promise.resolve([firstKontext]);
                    }

                    if (personId === secondPerson.id) {
                        return Promise.resolve([secondKontext]);
                    }

                    return Promise.resolve([]);
                },
            );

            personRepoMock.findById.mockImplementation((personId: PersonID): Promise<Option<Person<true>>> => {
                if (personId === firstPagePersonIds[0]) {
                    return Promise.resolve(DoFactory.createPerson(true, { id: personId }));
                }

                if (personId === secondPerson.id) {
                    return Promise.resolve(secondPerson);
                }

                return Promise.resolve(undefined);
            });

            adapterMock.upsertPerson.mockResolvedValueOnce(Err(error)).mockResolvedValueOnce(Ok());

            emailResolverServiceMock.findEmailsBySpshPersons.mockImplementation(
                (personIds: PersonID[]): Promise<Result<Map<PersonID, PersonEmailResponse | undefined>, DomainError>> =>
                    Promise.resolve(
                        Ok(
                            new Map(
                                personIds.map((personId: PersonID): [PersonID, PersonEmailResponse] => [
                                    personId,
                                    email,
                                ]),
                            ),
                        ),
                    ),
            );

            const result: Result<void, DomainError> = await sut.handleRolleUpdatedEvent(event);

            expectErrResult(result);
            expect(result.error).toEqual(
                new SchulconnexPushError(`[EventID: ${event.eventID}] Schulconnex push for rolle ${event.id} failed`, [
                    error,
                ]),
            );
            expect(personenkontextRepoMock.findPersonIdsByRolleWithoutKlassePaginated).toHaveBeenCalledTimes(2);
            expect(adapterMock.upsertPerson).toHaveBeenCalledTimes(2);
            expect(adapterMock.upsertPerson).toHaveBeenCalledWith(registry, createPushPersonDto(secondPerson));
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledWith(
                registry,
                createPushKontextDto(secondKontext, userLocks, email),
            );
        });
    });

    describe('handlePersonRenamedEvent', () => {
        it('should log receipt and return without updating person when no registries exist', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent(person);
            registryRepoMock.findAll.mockResolvedValueOnce([]);
            personRepoMock.findById.mockResolvedValueOnce(person);

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event);

            expectOkResult(result);
            expect(loggerMock.info).toHaveBeenCalledWith(
                `[EventID: ${event.eventID}] Schulconnex push for person ${person.id}: Received PersonRenamedEvent`,
            );
            expect(registryRepoMock.findAll).toHaveBeenCalledOnce();
            expect(personRepoMock.findById).toHaveBeenCalled();
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
        });

        it('should return error if person could not be found', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent(person);
            registryRepoMock.findAll.mockResolvedValueOnce([]);
            personRepoMock.findById.mockResolvedValueOnce(undefined);

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event);

            expectErrResult(result);
            expect(result.error).toEqual(new SchulconnexPushError(`Person ${person.id} not found`));

            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
        });

        it('should push person update to registry', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent(person);
            registryRepoMock.findAll.mockResolvedValueOnce([registry]);
            personRepoMock.findById.mockResolvedValueOnce(person);

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event);

            expectOkResult(result);
            expect(loggerMock.info).toHaveBeenCalledWith(
                `[EventID: ${event.eventID}] Schulconnex push for person ${person.id}: Received PersonRenamedEvent`,
            );
            expect(adapterMock.upsertPerson).toHaveBeenCalledWith(registry, createPushPersonDto(person));
        });

        it('should not push person update to registry if no contexts exist', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent(person);
            const secondRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-2', 'service-provider-2');
            registryRepoMock.findAll.mockResolvedValueOnce([secondRegistry]);
            personRepoMock.findById.mockResolvedValueOnce(person);
            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValueOnce([]);

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event);

            expectOkResult(result);
            expect(loggerMock.info).toHaveBeenCalledWith(
                `[EventID: ${event.eventID}] Schulconnex push for person ${person.id}: Received PersonRenamedEvent`,
            );
            expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).toHaveBeenCalledTimes(1);
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
        });

        it('should collect errors if upsert fails', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent(person);
            registryRepoMock.findAll.mockResolvedValueOnce([registry]);
            personRepoMock.findById.mockResolvedValueOnce(person);
            const error: DomainError = new DomainErrorMock('Person upsert failed');
            adapterMock.upsertPerson.mockResolvedValueOnce(Err(error));

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event);

            expectErrResult(result);
            expect(result.error).toEqual(new SchulconnexPushError(`Could not update Person ${person.id}`, [error]));
            expect(loggerMock.logUnknownAsError).toHaveBeenCalledWith(
                `[EventID: ${event.eventID}] Could not update Person ${person.id}`,
                error,
            );
            expect(adapterMock.upsertPerson).toHaveBeenCalledWith(registry, createPushPersonDto(person));
        });

        it('should call keepAlive', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent(person);
            registryRepoMock.findAll.mockResolvedValueOnce([registry]);
            personRepoMock.findById.mockResolvedValueOnce(person);
            const keepAlive: Mock<() => void> = vi.fn();

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event, keepAlive);

            expectOkResult(result);
            expect(keepAlive).toHaveBeenCalled();
        });
    });

    describe('handlePersonRenamedEvent', () => {
        it('should log receipt and return without updating person when no registries exist', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent(person);
            registryRepoMock.findAll.mockResolvedValueOnce([]);
            personRepoMock.findById.mockResolvedValueOnce(person);

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event);

            expectOkResult(result);
            expect(loggerMock.info).toHaveBeenCalledWith(
                `[EventID: ${event.eventID}] Schulconnex push for person ${person.id}: Received PersonRenamedEvent`,
            );
            expect(registryRepoMock.findAll).toHaveBeenCalledOnce();
            expect(personRepoMock.findById).toHaveBeenCalled();
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
        });

        it('should return error if person could not be found', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent(person);
            registryRepoMock.findAll.mockResolvedValueOnce([]);
            personRepoMock.findById.mockResolvedValueOnce(undefined);

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event);

            expectErrResult(result);
            expect(result.error).toEqual(new SchulconnexPushError(`Person ${person.id} not found`));
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
        });

        it('should push person update to registry', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent(person);
            registryRepoMock.findAll.mockResolvedValueOnce([registry]);
            personRepoMock.findById.mockResolvedValueOnce(person);

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event);

            expectOkResult(result);
            expect(loggerMock.info).toHaveBeenCalledWith(
                `[EventID: ${event.eventID}] Schulconnex push for person ${person.id}: Received PersonRenamedEvent`,
            );
            expect(adapterMock.upsertPerson).toHaveBeenCalledWith(registry, createPushPersonDto(person));
        });

        it('should not push person update to registry if no contexts exist', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent(person);
            const secondRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-2', 'service-provider-2');
            registryRepoMock.findAll.mockResolvedValueOnce([secondRegistry]);
            personRepoMock.findById.mockResolvedValueOnce(person);
            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValueOnce([]);

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event);

            expectOkResult(result);
            expect(loggerMock.info).toHaveBeenCalledWith(
                `[EventID: ${event.eventID}] Schulconnex push for person ${person.id}: Received PersonRenamedEvent`,
            );
            expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).toHaveBeenCalledTimes(1);
            expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
        });

        it('should collect errors if upsert fails', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent(person);
            registryRepoMock.findAll.mockResolvedValueOnce([registry]);
            personRepoMock.findById.mockResolvedValueOnce(person);
            const error: DomainError = new DomainErrorMock('Person upsert failed');
            adapterMock.upsertPerson.mockResolvedValueOnce(Err(error));

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event);

            expectErrResult(result);
            expect(result.error).toEqual(new SchulconnexPushError(`Could not update Person ${person.id}`, [error]));
            expect(loggerMock.logUnknownAsError).toHaveBeenCalledWith(
                `[EventID: ${event.eventID}] Could not update Person ${person.id}`,
                error,
            );
            expect(adapterMock.upsertPerson).toHaveBeenCalledWith(registry, createPushPersonDto(person));
        });

        it('should call keepAlive', async () => {
            const event: PersonRenamedEvent = createPersonRenamedEvent(person);
            registryRepoMock.findAll.mockResolvedValueOnce([registry]);
            personRepoMock.findById.mockResolvedValueOnce(person);
            const keepAlive: Mock<() => void> = vi.fn();

            const result: Result<void, DomainError> = await sut.handlePersonRenamedEvent(event, keepAlive);

            expectOkResult(result);
            expect(keepAlive).toHaveBeenCalled();
        });
    });

    describe('handlePersonenkontextUpdatedEvent', () => {
        describe('registry and context selection', () => {
            it('should log receipt and return without loading roles when no registries exist', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [newKontext]);
                registryRepoMock.findAll.mockResolvedValueOnce([]);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(loggerMock.info).toHaveBeenCalledWith(
                    `[EventID: ${event.eventID}] Schulconnex push for person ${person.id}: Received PersonenkontextUpdatedEvent`,
                );
                expect(registryRepoMock.findAll).toHaveBeenCalledOnce();
                expect(rolleRepoMock.findByIds).not.toHaveBeenCalled();
                expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
                expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
            });

            it('should propagate a failure while loading registries', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [newKontext]);
                const error: Error = new Error('Registry lookup failed');
                registryRepoMock.findAll.mockRejectedValueOnce(error);

                await expect(sut.handlePersonenkontextUpdatedEvent(event)).rejects.toBe(error);
                expect(rolleRepoMock.findByIds).not.toHaveBeenCalled();
            });

            it('should propagate a failure while loading roles', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [newKontext]);
                const error: Error = new Error('Role lookup failed');
                rolleRepoMock.findByIds.mockRejectedValueOnce(error);

                await expect(sut.handlePersonenkontextUpdatedEvent(event)).rejects.toBe(error);
                expect(organisationRepoMock.findByIds).not.toHaveBeenCalled();
                expect(userLockRepoMock.findByPersonId).not.toHaveBeenCalled();
            });

            it('should return success without pushing when the event has no contexts', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, []);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(rolleRepoMock.findByIds).toHaveBeenCalledExactlyOnceWith([]);
                expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
            });

            it('should load each non-class role only once across new, removed and current contexts', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(
                    person,
                    [
                        newKontext,
                        createKontext('new-class', {
                            orgaTyp: OrganisationsTyp.KLASSE,
                            rolleId: 'class-role',
                        }),
                    ],
                    [
                        removedKontext,
                        createKontext('removed-other', {
                            rolleId: 'rolle-2',
                        }),
                    ],
                    [
                        newKontext,
                        existingKontext,
                        createKontext('current-other', {
                            rolleId: 'rolle-3',
                        }),
                    ],
                );
                rolleRepoMock.findByIds.mockResolvedValueOnce(new Map());

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(rolleRepoMock.findByIds).toHaveBeenCalledExactlyOnceWith(['rolle-1', 'rolle-2', 'rolle-3']);
            });

            it('should ignore class contexts', async () => {
                const newClass: PersonenkontextEventKontextData = createKontext('new-class', {
                    orgaTyp: OrganisationsTyp.KLASSE,
                });
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [newClass]);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
                expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
            });

            it.each(['missing role', 'unrelated service provider'])(
                'should ignore contexts with a %s',
                async (scenario: string) => {
                    const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(
                        person,
                        [newKontext],
                        [removedKontext],
                    );
                    const rollen: Map<RolleID, Rolle<true>> = scenario === 'missing role'
                        ? new Map<RolleID, Rolle<true>>()
                        : new Map([
                              [
                                  rolle.id,
                                  DoFactory.createRolle(true, {
                                      serviceProviderIds: ['other-provider'],
                                  }),
                              ],
                          ]);
                    rolleRepoMock.findByIds.mockResolvedValueOnce(rollen);

                    const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                    expect(result).toEqual(Ok());
                    expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
                },
            );

            it('should not repush unchanged relevant contexts', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(
                    person,
                    [],
                    [],
                    [existingKontext],
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
            });
        });

        describe('creation', () => {
            it('should create the person before pushing all current contexts on first access', async () => {
                const secondKontext: PersonenkontextEventKontextData = createKontext('second-kontext', {
                    orgaId: 'schule-2',
                    orgaKennung: '7654321',
                });
                const secondPersistedKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                    secondKontext,
                    person,
                    registry,
                );
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [
                    newKontext,
                    secondKontext,
                ]);

                organisationRepoMock.findByIds.mockResolvedValueOnce(
                    new Map([
                        [newKontext.orgaId, persistedKontext.organisation],
                        [secondKontext.orgaId, secondPersistedKontext.organisation],
                    ]),
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(adapterMock.upsertPerson).toHaveBeenCalledExactlyOnceWith(registry, createPushPersonDto(person));
                expect(adapterMock.upsertPerson).toHaveBeenCalledBefore(adapterMock.upsertPersonenkontext);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledTimes(2);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenNthCalledWith(1, registry, expectedPushKontext);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenNthCalledWith(
                    2,
                    registry,
                    createPushKontextDto(secondPersistedKontext, userLocks, email),
                );
                expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).not.toHaveBeenCalled();
            });

            it('should only push new contexts without recreating a person with existing access', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(
                    person,
                    [newKontext],
                    [],
                    [newKontext, existingKontext],
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    expectedPushKontext,
                );
                expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).not.toHaveBeenCalled();
            });

            it('should push replacement contexts before deleting removed contexts', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(
                    person,
                    [newKontext],
                    [removedKontext],
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledBefore(adapterMock.deletePersonenkontext);
                expect(adapterMock.deletePerson).not.toHaveBeenCalled();
            });

            it('should handle Kafka events through the same public handler', async () => {
                const baseEvent: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [newKontext]);
                const event: KafkaPersonenkontextUpdatedEvent = new KafkaPersonenkontextUpdatedEvent(
                    baseEvent.person,
                    baseEvent.newKontexte,
                    baseEvent.removedKontexte,
                    baseEvent.currentKontexte,
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(adapterMock.upsertPerson).toHaveBeenCalledExactlyOnceWith(registry, createPushPersonDto(person));
            });
        });

        describe('deletion', () => {
            it('should delete removed contexts but retain a person with remaining relevant contexts', async () => {
                const secondRemovedKontext: PersonenkontextEventKontextData = createKontext('second-removed');
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(
                    person,
                    [],
                    [removedKontext, secondRemovedKontext],
                    [existingKontext],
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledTimes(2);
                expect(adapterMock.deletePerson).not.toHaveBeenCalled();
            });

            it('should delete the person after deleting their last relevant context', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(
                    person,
                    [],
                    [removedKontext],
                    [],
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    person.id,
                    removedKontext.id,
                );
                expect(adapterMock.deletePerson).toHaveBeenCalledExactlyOnceWith(registry, person.id);
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledBefore(adapterMock.deletePerson);
            });

            it('should ignore class and unrelated contexts when deciding whether to delete the person', async () => {
                const classKontext: PersonenkontextEventKontextData = createKontext('class-kontext', {
                    orgaTyp: OrganisationsTyp.KLASSE,
                });
                const unrelatedKontext: PersonenkontextEventKontextData = createKontext('unrelated-kontext', {
                    rolleId: 'unrelated-role',
                });
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(
                    person,
                    [],
                    [removedKontext, classKontext, unrelatedKontext],
                    [classKontext, unrelatedKontext],
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(adapterMock.deletePerson).toHaveBeenCalledExactlyOnceWith(registry, person.id);
            });
        });

        describe('push data', () => {
            it('should resolve email addresses through the email microservice', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [newKontext]);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(emailResolverServiceMock.findEmailsBySpshPersons).toHaveBeenCalledExactlyOnceWith([person.id]);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    expectedPushKontext,
                );
            });

            it('should pass an undefined email when no email is available', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [newKontext]);
                emailResolverServiceMock.findEmailsBySpshPersons.mockResolvedValueOnce(
                    Ok(new Map<PersonID, PersonEmailResponse | undefined>()),
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                    registry,
                    createPushKontextDto(persistedKontext, userLocks, undefined),
                );
            });

            it('should push a context from the event when it no longer exists in the database', async () => {
                const eventKontext: PersonenkontextEventKontextData = createKontext('event-kontext', {
                    orgaKennung: 'event-kennung',
                });
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [eventKontext]);

                const persistedOrganisationSource: KontextWithOrgaAndRolle = createPersistedKontext(
                    createKontext('persisted-kontext', {
                        orgaId: eventKontext.orgaId,
                        orgaKennung: 'current-database-kennung',
                    }),
                    person,
                    registry,
                );

                organisationRepoMock.findByIds.mockResolvedValueOnce(
                    new Map([[eventKontext.orgaId, persistedOrganisationSource.organisation]]),
                );

                const expectedKontext: SchulconnexPushPersonenkontextDto = {
                    id: eventKontext.id,
                    personId: event.person.id,
                    rolleId: eventKontext.rolleId,
                    rolle: eventKontext.rolle,
                    organisation: {
                        id: eventKontext.orgaId,
                        kennung: eventKontext.orgaKennung,
                        name: persistedOrganisationSource.organisation.name,
                        typ: eventKontext.orgaTyp,
                    },
                    userLocks,
                    email,
                };

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(organisationRepoMock.findByIds).toHaveBeenCalledExactlyOnceWith([eventKontext.orgaId]);
                expect(adapterMock.upsertPerson).toHaveBeenCalledExactlyOnceWith(registry, createPushPersonDto(person));
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(registry, expectedKontext);
                expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).not.toHaveBeenCalled();
            });

            it('should stop context creation and deletion when resolving emails fails', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(
                    person,
                    [newKontext],
                    [removedKontext],
                );
                const error: DomainError = new DomainErrorMock('Email microservice lookup failed');
                emailResolverServiceMock.findEmailsBySpshPersons.mockResolvedValueOnce(Err(error));

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectPushFailure(result, event, [error]);
                expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
                expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
                expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
            });

            it('should aggregate unexpected errors thrown while loading organisations', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [newKontext]);
                const error: Error = new Error('Organisation lookup failed');
                organisationRepoMock.findByIds.mockRejectedValueOnce(error);

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectPushFailure(result, event, [error]);
                expect(loggerMock.logUnknownAsError).toHaveBeenCalledExactlyOnceWith(
                    `[EventID: ${event.eventID}] Schulconnex push for person ${person.id}: Registry ${registry.id} failed`,
                    error,
                );
            });

            it('should return an error when a requested organisation cannot be loaded', async () => {
                const missingKontext: PersonenkontextEventKontextData = createKontext('missing-kontext', {
                    orgaId: 'missing-schule',
                });
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [missingKontext]);
                organisationRepoMock.findByIds.mockResolvedValueOnce(new Map());

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectPushFailure(result, event, [
                    new SchulconnexPushError(`Organisation ${missingKontext.orgaId} not found`),
                ]);
                expect(adapterMock.upsertPerson).not.toHaveBeenCalled();
                expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
            });
        });

        describe('adapter failures', () => {
            it('should stop before pushing contexts when creating the person fails', async () => {
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [newKontext]);
                const error: DomainError = new DomainErrorMock('Person upsert failed');
                adapterMock.upsertPerson.mockResolvedValueOnce(Err(error));

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectPushFailure(result, event, [error]);
                expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
            });

            it('should stop remaining upserts and deletions when a context upsert fails', async () => {
                const secondKontext: PersonenkontextEventKontextData = createKontext('second-kontext', {
                    orgaId: 'schule-2',
                });
                const secondPersistedKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                    secondKontext,
                    person,
                    registry,
                );
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(
                    person,
                    [newKontext, secondKontext],
                    [removedKontext],
                );
                const error: DomainError = new DomainErrorMock('Context upsert failed');

                organisationRepoMock.findByIds.mockResolvedValueOnce(
                    new Map([
                        [newKontext.orgaId, persistedKontext.organisation],
                        [secondKontext.orgaId, secondPersistedKontext.organisation],
                    ]),
                );
                adapterMock.upsertPersonenkontext.mockResolvedValueOnce(Ok()).mockResolvedValueOnce(Err(error));

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectPushFailure(result, event, [error]);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledTimes(2);
                expect(adapterMock.deletePersonenkontext).not.toHaveBeenCalled();
            });

            it('should stop remaining deletions when a context deletion fails', async () => {
                const secondRemovedKontext: PersonenkontextEventKontextData = createKontext('second-removed');
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(
                    person,
                    [],
                    [removedKontext, secondRemovedKontext],
                    [],
                );
                const error: DomainError = new DomainErrorMock('Context deletion failed');
                adapterMock.deletePersonenkontext.mockResolvedValueOnce(Ok()).mockResolvedValueOnce(Err(error));

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectPushFailure(result, event, [error]);
                expect(adapterMock.deletePersonenkontext).toHaveBeenCalledTimes(2);
                expect(adapterMock.deletePerson).not.toHaveBeenCalled();
            });
        });

        describe('multiple registries', () => {
            it('should independently select contexts for each registry service provider', async () => {
                const secondRegistry: SchulconnexPushRegistry<true> = createRegistry(
                    'registry-2',
                    'service-provider-2',
                );
                const secondRolle: Rolle<true> = DoFactory.createRolle(true, {
                    id: 'rolle-2',
                    rollenart: RollenArt.LEHR,
                    serviceProviderIds: [secondRegistry.serviceProviderId],
                });
                const secondKontext: PersonenkontextEventKontextData = createKontext('second-kontext', {
                    rolleId: secondRolle.id,
                    orgaId: 'schule-2',
                });
                const secondPersistedKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                    secondKontext,
                    person,
                    secondRegistry,
                );
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [
                    newKontext,
                    secondKontext,
                ]);

                registryRepoMock.findAll.mockResolvedValueOnce([registry, secondRegistry]);
                rolleRepoMock.findByIds.mockResolvedValueOnce(
                    new Map([
                        [rolle.id, rolle],
                        [secondRolle.id, secondRolle],
                    ]),
                );
                organisationRepoMock.findByIds.mockResolvedValue(
                    new Map([
                        [newKontext.orgaId, persistedKontext.organisation],
                        [secondKontext.orgaId, secondPersistedKontext.organisation],
                    ]),
                );

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expect(result).toEqual(Ok());
                expect(adapterMock.upsertPerson).toHaveBeenCalledTimes(2);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledWith(registry, expectedPushKontext);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledWith(
                    secondRegistry,
                    createPushKontextDto(secondPersistedKontext, userLocks, email),
                );
            });

            it('should aggregate returned and thrown failures while still pushing successful registries', async () => {
                const secondRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-2');
                const thirdRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-3');
                const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [newKontext]);
                const returnedError: DomainError = new DomainErrorMock('First registry failed');
                const thrownError: Error = new Error('Second registry failed');

                registryRepoMock.findAll.mockResolvedValueOnce([registry, secondRegistry, thirdRegistry]);
                adapterMock.upsertPerson
                    .mockResolvedValueOnce(Err(returnedError))
                    .mockRejectedValueOnce(thrownError)
                    .mockResolvedValueOnce(Ok());

                const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event);

                expectPushFailure(result, event, [returnedError, thrownError]);
                expect(adapterMock.upsertPerson).toHaveBeenCalledTimes(3);
                expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledTimes(1);
                expect(loggerMock.logUnknownAsError).toHaveBeenCalledTimes(2);
            });
        });
    });

    describe('handleEmailAddressChanged', () => {
        it('should update all relevant personenkontexte with the primary email from the event and return Ok', async () => {
            const newPrimaryEmail: PersonEmailResponse = {
                address: 'new@example.org',
                status: EmailAddressStatus.ENABLED,
            };
            const event: EmailMicroserviceAddressChangedEvent = new EmailMicroserviceAddressChangedEvent(
                person.id,
                newPrimaryEmail.address,
                undefined,
                'old@example.org',
                undefined,
            );

            const result: Result<void, DomainError> = await sut.handleEmailAddressChanged(event);

            expect(result).toEqual(Ok());
            expect(registryRepoMock.findAll).toHaveBeenCalledOnce();
            expect(userLockRepoMock.findByPersonId).toHaveBeenCalledExactlyOnceWith(person.id);
            expect(emailResolverServiceMock.findEmailBySpshPerson).not.toHaveBeenCalled();
            expect(
                personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle,
            ).toHaveBeenCalledExactlyOnceWith(person.id, registry.serviceProviderId);
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                createPushKontextDto(persistedKontext, userLocks, newPrimaryEmail),
            );
        });

        it('should push no email when the event contains no primary email', async () => {
            const event: EmailMicroserviceAddressChangedEvent = new EmailMicroserviceAddressChangedEvent(
                person.id,
                undefined,
                undefined,
                'old@example.org',
                undefined,
            );

            const result: Result<void, DomainError> = await sut.handleEmailAddressChanged(event);

            expect(result).toEqual(Ok());
            expect(emailResolverServiceMock.findEmailBySpshPerson).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                createPushKontextDto(persistedKontext, userLocks, undefined),
            );
        });

        it('should not push when no relevant personenkontexte exist', async () => {
            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValueOnce([]);
            const event: EmailMicroserviceAddressChangedEvent = new EmailMicroserviceAddressChangedEvent(
                person.id,
                'new@example.org',
                undefined,
                undefined,
                undefined,
            );

            const result: Result<void, DomainError> = await sut.handleEmailAddressChanged(event);

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });
    });

    describe('handleLocksForPersonChanged', () => {
        it('should update all relevant personenkontexte with current locks and resolved email', async () => {
            const currentLocks: UserLock[] = [
                UserLock.construct(person.id, 'admin-id', new Date(), PersonLockOccasion.MANUELL_GESPERRT, new Date()),
            ];
            const currentEmail: PersonEmailResponse = {
                address: 'current@example.org',
                status: EmailAddressStatus.ENABLED,
            };
            userLockRepoMock.findByPersonId.mockResolvedValueOnce(currentLocks);
            emailResolverServiceMock.findEmailBySpshPerson.mockResolvedValueOnce(currentEmail);
            const event: LocksForPersonChangedEvent = new LocksForPersonChangedEvent(person.id, [], []);

            const result: Result<void, DomainError> = await sut.handleLocksForPersonChanged(event);

            expect(result).toEqual(Ok());
            expect(emailResolverServiceMock.findEmailBySpshPerson).toHaveBeenCalledExactlyOnceWith(person.id);
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                createPushKontextDto(persistedKontext, currentLocks, currentEmail),
            );
        });

        it('should use current locks instead of locks from the event', async () => {
            const currentLocks: UserLock[] = [
                UserLock.construct(person.id, 'admin-id', new Date(), PersonLockOccasion.MANUELL_GESPERRT, new Date()),
            ];
            userLockRepoMock.findByPersonId.mockResolvedValueOnce(currentLocks);
            const event: LocksForPersonChangedEvent = new LocksForPersonChangedEvent(
                person.id,
                [
                    {
                        locked_until: new Date(),
                        locked_occasion: PersonLockOccasion.MANUELL_GESPERRT,
                    },
                ],
                [
                    {
                        locked_until: undefined,
                        locked_occasion: PersonLockOccasion.MANUELL_GESPERRT,
                    },
                ],
            );

            const result: Result<void, DomainError> = await sut.handleLocksForPersonChanged(event);

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledExactlyOnceWith(
                registry,
                createPushKontextDto(persistedKontext, currentLocks, undefined),
            );
        });

        it('should not push when no relevant personenkontexte exist', async () => {
            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValueOnce([]);
            const event: LocksForPersonChangedEvent = new LocksForPersonChangedEvent(person.id, [], []);

            const result: Result<void, DomainError> = await sut.handleLocksForPersonChanged(event);

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
            expect(emailResolverServiceMock.findEmailBySpshPerson).toHaveBeenCalledExactlyOnceWith(person.id);
        });
    });

    describe('email and lock update selection', () => {
        it('should update relevant personenkontexte for every registry', async () => {
            const newPrimaryEmail: PersonEmailResponse = {
                address: 'new@example.org',
                status: EmailAddressStatus.ENABLED,
            };
            const secondRegistry: SchulconnexPushRegistry<true> = createRegistry('registry-2', 'service-provider-2');
            const secondKontextData: PersonenkontextEventKontextData = createKontext('second-kontext');
            const secondPersistedKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                secondKontextData,
                person,
                secondRegistry,
            );

            registryRepoMock.findAll.mockResolvedValueOnce([registry, secondRegistry]);
            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockImplementation(
                (_personId: PersonID, serviceProviderId: string): Promise<KontextWithOrgaAndRolle[]> =>
                    Promise.resolve(
                        serviceProviderId === registry.serviceProviderId
                            ? [persistedKontext]
                            : [secondPersistedKontext],
                    ),
            );

            const event: EmailMicroserviceAddressChangedEvent = new EmailMicroserviceAddressChangedEvent(
                person.id,
                newPrimaryEmail.address,
                undefined,
                undefined,
                undefined,
            );

            const result: Result<void, DomainError> = await sut.handleEmailAddressChanged(event);

            expect(result).toEqual(Ok());
            expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).toHaveBeenCalledTimes(2);
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledTimes(2);
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledWith(
                registry,
                createPushKontextDto(persistedKontext, userLocks, newPrimaryEmail),
            );
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledWith(
                secondRegistry,
                createPushKontextDto(secondPersistedKontext, userLocks, newPrimaryEmail),
            );
        });

        it('should not resolve personenkontexte when no registries exist', async () => {
            registryRepoMock.findAll.mockResolvedValueOnce([]);
            const event: EmailMicroserviceAddressChangedEvent = new EmailMicroserviceAddressChangedEvent(
                person.id,
                'new@example.org',
                undefined,
                undefined,
                undefined,
            );

            const result: Result<void, DomainError> = await sut.handleEmailAddressChanged(event);

            expect(result).toEqual(Ok());
            expect(personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle).not.toHaveBeenCalled();
            expect(adapterMock.upsertPersonenkontext).not.toHaveBeenCalled();
        });

        it('should update all relevant personenkontexte for a registry sequentially', async () => {
            const newPrimaryEmail: PersonEmailResponse = {
                address: 'new@example.org',
                status: EmailAddressStatus.ENABLED,
            };
            const secondKontextData: PersonenkontextEventKontextData = createKontext('second-kontext');
            const secondPersistedKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                secondKontextData,
                person,
                registry,
            );

            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValueOnce([
                persistedKontext,
                secondPersistedKontext,
            ]);

            let resolveFirstPush: ((result: Result<void, DomainError>) => void) | undefined;
            const firstPush: Promise<Result<void, DomainError>> = new Promise(
                (resolve: (value: Result<void, DomainError>) => void): void => {
                    resolveFirstPush = resolve;
                },
            );
            adapterMock.upsertPersonenkontext.mockReturnValueOnce(firstPush).mockResolvedValueOnce(Ok());

            const event: EmailMicroserviceAddressChangedEvent = new EmailMicroserviceAddressChangedEvent(
                person.id,
                newPrimaryEmail.address,
                undefined,
                undefined,
                undefined,
            );
            const handling: Promise<Result<void, DomainError>> = sut.handleEmailAddressChanged(event);

            try {
                await vi.waitFor(() => {
                    expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledTimes(1);
                });
            } finally {
                resolveFirstPush?.(Ok());
            }

            const result: Result<void, DomainError> = await handling;

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPersonenkontext).toHaveBeenNthCalledWith(
                2,
                registry,
                createPushKontextDto(secondPersistedKontext, userLocks, newPrimaryEmail),
            );
        });
    });

    describe('email and lock update error handling', () => {
        it('should return Err when pushing a personenkontext fails', async () => {
            const error: SchulconnexPushError = new SchulconnexPushError('Push failed');
            adapterMock.upsertPersonenkontext.mockResolvedValueOnce(Err(error));
            const event: EmailMicroserviceAddressChangedEvent = new EmailMicroserviceAddressChangedEvent(
                person.id,
                'new@example.org',
                undefined,
                undefined,
                undefined,
            );

            const result: Result<void, DomainError> = await sut.handleEmailAddressChanged(event);

            expect(result.ok).toBe(false);
            expect(loggerMock.logUnknownAsError).toHaveBeenCalledWith(
                expect.stringContaining(
                    `Could not update Personenkontext ${persistedKontext.personenkontext.id} for person ${person.id}`,
                ),
                error,
            );
        });

        it('should propagate push failures from the locks handler', async () => {
            const error: SchulconnexPushError = new SchulconnexPushError('Push failed');
            adapterMock.upsertPersonenkontext.mockResolvedValueOnce(Err(error));
            const event: LocksForPersonChangedEvent = new LocksForPersonChangedEvent(person.id, [], []);

            const result: Result<void, DomainError> = await sut.handleLocksForPersonChanged(event);

            expect(result.ok).toBe(false);
        });

        it('should continue pushing remaining personenkontexte and return Err', async () => {
            const newPrimaryEmail: PersonEmailResponse = {
                address: 'new@example.org',
                status: EmailAddressStatus.ENABLED,
            };
            const secondKontextData: PersonenkontextEventKontextData = createKontext('second-kontext');
            const secondPersistedKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                secondKontextData,
                person,
                registry,
            );
            const error: SchulconnexPushError = new SchulconnexPushError('Push failed');

            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValueOnce([
                persistedKontext,
                secondPersistedKontext,
            ]);
            adapterMock.upsertPersonenkontext.mockResolvedValueOnce(Err(error)).mockResolvedValueOnce(Ok());

            const event: EmailMicroserviceAddressChangedEvent = new EmailMicroserviceAddressChangedEvent(
                person.id,
                newPrimaryEmail.address,
                undefined,
                undefined,
                undefined,
            );

            const result: Result<void, DomainError> = await sut.handleEmailAddressChanged(event);

            expect(result.ok).toBe(false);
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledTimes(2);
            expect(loggerMock.logUnknownAsError).toHaveBeenCalledOnce();
        });
    });

    describe('keepAlive', () => {
        it('should keep the handler alive after each creation adapter operation', async () => {
            const secondKontext: PersonenkontextEventKontextData = createKontext('second-kontext', {
                orgaId: 'schule-2',
            });
            const secondPersistedKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                secondKontext,
                person,
                registry,
            );
            const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(person, [
                newKontext,
                secondKontext,
            ]);
            const keepAlive: Mock<() => void> = vi.fn();

            organisationRepoMock.findByIds.mockResolvedValueOnce(
                new Map([
                    [newKontext.orgaId, persistedKontext.organisation],
                    [secondKontext.orgaId, secondPersistedKontext.organisation],
                ]),
            );

            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event, keepAlive);

            expect(result).toEqual(Ok());
            expect(keepAlive).toHaveBeenCalledTimes(3);
            expect(adapterMock.upsertPerson).toHaveBeenCalledBefore(keepAlive);
            expect(keepAlive).toHaveBeenCalledBefore(adapterMock.upsertPersonenkontext);

            const [firstContextUpsert, secondContextUpsert]: number[] =
                adapterMock.upsertPersonenkontext.mock.invocationCallOrder;

            assert.isDefined(firstContextUpsert);
            assert.isDefined(secondContextUpsert);

            expect(keepAlive.mock.invocationCallOrder[1]).toBeGreaterThan(firstContextUpsert);
            expect(keepAlive.mock.invocationCallOrder[1]).toBeLessThan(secondContextUpsert);
            expect(keepAlive.mock.invocationCallOrder[2]).toBeGreaterThan(secondContextUpsert);
        });

        it('should keep the handler alive after each deletion adapter operation', async () => {
            const secondRemovedKontext: PersonenkontextEventKontextData = createKontext('second-removed');
            const event: PersonenkontextUpdatedEvent = createPersonenkontextUpdateEvent(
                person,
                [],
                [removedKontext, secondRemovedKontext],
                [],
            );
            const keepAlive: Mock<() => void> = vi.fn();

            const result: Result<void, DomainError> = await sut.handlePersonenkontextUpdatedEvent(event, keepAlive);

            expect(result).toEqual(Ok());
            expect(keepAlive).toHaveBeenCalledTimes(3);
            expect(adapterMock.deletePersonenkontext).toHaveBeenCalledBefore(keepAlive);

            const [, secondContextDeletion]: number[] = adapterMock.deletePersonenkontext.mock.invocationCallOrder;

            const [personDeletion]: number[] = adapterMock.deletePerson.mock.invocationCallOrder;

            assert.isDefined(secondContextDeletion);
            assert.isDefined(personDeletion);

            expect(keepAlive.mock.invocationCallOrder[0]).toBeLessThan(secondContextDeletion);
            expect(keepAlive.mock.invocationCallOrder[1]).toBeGreaterThan(secondContextDeletion);
            expect(keepAlive.mock.invocationCallOrder[1]).toBeLessThan(personDeletion);
            expect(keepAlive.mock.invocationCallOrder[2]).toBeGreaterThan(personDeletion);
        });

        it('should call keepAlive after updating a personenkontext for an email change', async () => {
            const keepAlive: Mock<() => void> = vi.fn();
            const event: EmailMicroserviceAddressChangedEvent = new EmailMicroserviceAddressChangedEvent(
                person.id,
                'new@example.org',
                undefined,
                'old@example.org',
                undefined,
            );

            const result: Result<void, DomainError> = await sut.handleEmailAddressChanged(event, keepAlive);

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledOnce();
            expect(keepAlive).toHaveBeenCalledOnce();
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledBefore(keepAlive);
        });

        it('should call keepAlive after updating a personenkontext for a lock change', async () => {
            const keepAlive: Mock<() => void> = vi.fn();
            const event: LocksForPersonChangedEvent = new LocksForPersonChangedEvent(person.id, [], []);

            const result: Result<void, DomainError> = await sut.handleLocksForPersonChanged(event, keepAlive);

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledOnce();
            expect(keepAlive).toHaveBeenCalledOnce();
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledBefore(keepAlive);
        });

        it('should call keepAlive after every personenkontext update', async () => {
            const keepAlive: Mock<() => void> = vi.fn();
            const secondKontextData: PersonenkontextEventKontextData = createKontext('second-kontext');
            const secondPersistedKontext: KontextWithOrgaAndRolle = createPersistedKontext(
                secondKontextData,
                person,
                registry,
            );

            personenkontextRepoMock.findByPersonAndServiceProviderWithOrgaAndRolle.mockResolvedValueOnce([
                persistedKontext,
                secondPersistedKontext,
            ]);

            const event: EmailMicroserviceAddressChangedEvent = new EmailMicroserviceAddressChangedEvent(
                person.id,
                'new@example.org',
                undefined,
                'old@example.org',
                undefined,
            );

            const result: Result<void, DomainError> = await sut.handleEmailAddressChanged(event, keepAlive);

            expect(result).toEqual(Ok());
            expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledTimes(2);
            expect(keepAlive).toHaveBeenCalledTimes(2);

            const [firstUpsert, secondUpsert]: number[] = adapterMock.upsertPersonenkontext.mock.invocationCallOrder;
            const [firstKeepAlive, secondKeepAlive]: number[] = keepAlive.mock.invocationCallOrder;

            assert.isDefined(firstUpsert);
            assert.isDefined(secondUpsert);
            assert.isDefined(firstKeepAlive);
            assert.isDefined(secondKeepAlive);

            expect(firstKeepAlive).toBeGreaterThan(firstUpsert);
            expect(firstKeepAlive).toBeLessThan(secondUpsert);
            expect(secondKeepAlive).toBeGreaterThan(secondUpsert);
        });
    });

    describe('concurrency handling', () => {
        it('should serialize email and lock updates for the same person', async () => {
            const newPrimaryEmail: PersonEmailResponse = {
                address: 'new@example.org',
                status: EmailAddressStatus.ENABLED,
            };
            const currentLock: UserLock = UserLock.construct(
                person.id,
                'admin-id',
                new Date(),
                PersonLockOccasion.MANUELL_GESPERRT,
                new Date(),
            );
            const currentEmail: PersonEmailResponse = {
                address: 'current@example.org',
                status: EmailAddressStatus.ENABLED,
            };

            userLockRepoMock.findByPersonId.mockResolvedValueOnce([]).mockResolvedValueOnce([currentLock]);
            emailResolverServiceMock.findEmailBySpshPerson.mockResolvedValueOnce(currentEmail);

            let resolveFirstPush: ((result: Result<void, DomainError>) => void) | undefined;
            const firstPush: Promise<Result<void, DomainError>> = new Promise(
                (resolve: (value: Result<void, DomainError>) => void): void => {
                    resolveFirstPush = resolve;
                },
            );

            adapterMock.upsertPersonenkontext.mockReturnValueOnce(firstPush).mockResolvedValueOnce(Ok());

            const emailEvent: EmailMicroserviceAddressChangedEvent = new EmailMicroserviceAddressChangedEvent(
                person.id,
                newPrimaryEmail.address,
                undefined,
                'old@example.org',
                undefined,
            );
            const locksEvent: LocksForPersonChangedEvent = new LocksForPersonChangedEvent(person.id, [], []);

            const emailHandling: Promise<Result<void, DomainError>> = sut.handleEmailAddressChanged(emailEvent);
            let locksHandling: Promise<Result<void, DomainError>> | undefined;

            try {
                await vi.waitFor(() => {
                    expect(adapterMock.upsertPersonenkontext).toHaveBeenCalledTimes(1);
                });

                locksHandling = sut.handleLocksForPersonChanged(locksEvent);
                await Promise.resolve();

                expect(userLockRepoMock.findByPersonId).toHaveBeenCalledTimes(1);
                expect(emailResolverServiceMock.findEmailBySpshPerson).not.toHaveBeenCalled();
            } finally {
                resolveFirstPush?.(Ok());
            }

            // eslint-disable-next-line @typescript-eslint/no-misused-promises
            if (!locksHandling) {
                throw new Error('Locks handling was not started');
            }

            const [emailResult, locksResult]: [Result<void, DomainError>, Result<void, DomainError>] =
                await Promise.all([emailHandling, locksHandling]);

            expect(emailResult).toEqual(Ok());
            expect(locksResult).toEqual(Ok());
            expect(userLockRepoMock.findByPersonId).toHaveBeenCalledTimes(2);
            expect(emailResolverServiceMock.findEmailBySpshPerson).toHaveBeenCalledExactlyOnceWith(person.id);
            expect(adapterMock.upsertPersonenkontext).toHaveBeenNthCalledWith(
                1,
                registry,
                createPushKontextDto(persistedKontext, [], newPrimaryEmail),
            );
            expect(adapterMock.upsertPersonenkontext).toHaveBeenNthCalledWith(
                2,
                registry,
                createPushKontextDto(persistedKontext, [currentLock], currentEmail),
            );
        });
    });
});
