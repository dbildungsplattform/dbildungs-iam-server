import { faker } from '@faker-js/faker';
import { MikroORM } from '@mikro-orm/core';
import { EntityManager } from '@mikro-orm/postgresql';
import { Test, type TestingModule } from '@nestjs/testing';
import {
    ConfigTestModule,
    DatabaseTestModule,
    DEFAULT_TIMEOUT_FOR_TESTCONTAINERS,
    DoFactory,
} from '../../../../test/utils/index.js';
import { createAndPersistOrganisation } from '../../../../test/utils/organisation-test-helper.js';
import { createAndPersistPersonenkontext } from '../../../../test/utils/personenkontext-test-helper.js';
import { createAndPersistServiceProvider } from '../../../../test/utils/service-provider-test-helper.js';
import { OrganisationsTyp } from '../../organisation/domain/organisation.enums.js';
import { type OrganisationEntity } from '../../organisation/persistence/organisation.entity.js';
import { PersonEntity } from '../../person/persistence/person.entity.js';
import { mapAggregateToData } from '../../person/persistence/person.repository.js';
import { RollenArt } from '../../rolle/domain/rolle.enums.js';
import { RolleServiceProviderEntity } from '../../rolle/entity/rolle-service-provider.entity.js';
import { RolleEntity } from '../../rolle/entity/rolle.entity.js';
import { RollenerweiterungEntity } from '../../rolle/entity/rollenerweiterung.entity.js';
import { type ServiceProvider } from '../../service-provider/domain/service-provider.js';
import {
    type ErweiterterServiceProviderForPkId,
    type ExternalPkData,
    PersonenkontextExternalReadRepo,
} from './personenkontext-external-read.repo.js';
import { type PersonenkontextEntity } from './personenkontext.entity.js';

describe('PersonenkontextExternalReadRepo', () => {
    let module: TestingModule;
    let sut: PersonenkontextExternalReadRepo;
    let orm: MikroORM;
    let em: EntityManager;

    beforeAll(async () => {
        module = await Test.createTestingModule({
            imports: [ConfigTestModule, DatabaseTestModule.forRoot({ isDatabaseRequired: true })],
            providers: [PersonenkontextExternalReadRepo],
        }).compile();

        sut = module.get(PersonenkontextExternalReadRepo);
        orm = module.get(MikroORM);
        em = module.get(EntityManager);

        await DatabaseTestModule.setupDatabase(orm);
    }, DEFAULT_TIMEOUT_FOR_TESTCONTAINERS);

    afterAll(async () => {
        await module.close();
    });

    beforeEach(async () => {
        await DatabaseTestModule.clearDatabase(orm);
    });

    async function createPerson(): Promise<PersonEntity> {
        const person: PersonEntity = em.create(PersonEntity, mapAggregateToData(DoFactory.createPerson(false)));
        await em.persist(person).flush();

        return person;
    }

    async function createRolle(
        rollenart: RollenArt,
        serviceProviders: ServiceProvider<true>[] = [],
    ): Promise<RolleEntity> {
        const rolle: RolleEntity = em.create(RolleEntity, {
            name: faker.word.noun(),
            administeredBySchulstrukturknoten: faker.string.uuid(),
            rollenart,
            istTechnisch: false,
        });
        await em.persist(rolle).flush();
        for (const serviceProvider of serviceProviders) {
            em.persist(em.create(RolleServiceProviderEntity, { rolle: rolle.id, serviceProvider: serviceProvider.id }));
        }
        await em.flush();

        return rolle;
    }

    async function createRollenerweiterung(
        organisationId: string,
        rolleId: string,
        serviceProviderId: string,
    ): Promise<void> {
        await em.persist(em.create(RollenerweiterungEntity, { organisationId, rolleId, serviceProviderId })).flush();
    }

    describe('findExternalPkData', () => {
        it('should return the external data of all Personenkontexte of the person', async () => {
            const person: PersonEntity = await createPerson();
            const otherPerson: PersonEntity = await createPerson();
            const organisation: OrganisationEntity = await createAndPersistOrganisation(
                em,
                undefined,
                OrganisationsTyp.SCHULE,
            );
            const serviceProvider: ServiceProvider<true> = await createAndPersistServiceProvider(em);
            const rolleWithSp: RolleEntity = await createRolle(RollenArt.LEHR, [serviceProvider]);
            const rolleWithoutSp: RolleEntity = await createRolle(RollenArt.LERN);
            const pkWithSp: PersonenkontextEntity = await createAndPersistPersonenkontext(
                em,
                person.id,
                rolleWithSp.id,
                organisation.id,
            );
            const pkWithoutSp: PersonenkontextEntity = await createAndPersistPersonenkontext(
                em,
                person.id,
                rolleWithoutSp.id,
                organisation.id,
            );
            await createAndPersistPersonenkontext(em, otherPerson.id, rolleWithSp.id, organisation.id);

            // force a fresh read, otherwise the already-managed service-provider entity would keep its excluded logo
            em.clear();
            const result: ExternalPkData[] = await sut.findExternalPkData(person.id);

            expect(result).toHaveLength(2);
            expect(result).toEqual(
                expect.arrayContaining([
                    {
                        pkId: pkWithSp.id,
                        rolleId: rolleWithSp.id,
                        rollenart: RollenArt.LEHR,
                        kennung: organisation.kennung,
                        organisationId: organisation.id,
                        organisationTyp: OrganisationsTyp.SCHULE,
                        serviceProvider: [expect.objectContaining({ id: serviceProvider.id })],
                    },
                    {
                        pkId: pkWithoutSp.id,
                        rolleId: rolleWithoutSp.id,
                        rollenart: RollenArt.LERN,
                        kennung: organisation.kennung,
                        organisationId: organisation.id,
                        organisationTyp: OrganisationsTyp.SCHULE,
                        serviceProvider: [],
                    },
                ]),
            );
            const resultSp: ServiceProvider<true> | undefined = result.find(
                (pk: ExternalPkData) => pk.pkId === pkWithSp.id,
            )?.serviceProvider?.[0];
            expect(resultSp?.keycloakClientId).toBe(serviceProvider.keycloakClientId);
            expect(resultSp?.logo).toBeUndefined();
            expect(resultSp?.logoMimeType).toBeUndefined();
        });

        it('should return an empty array if the person has no Personenkontexte', async () => {
            const person: PersonEntity = await createPerson();

            const result: ExternalPkData[] = await sut.findExternalPkData(person.id);

            expect(result).toEqual([]);
        });
    });

    describe('findErweiterteServiceProviderByPersonId', () => {
        it('should return service providers granted by a Rollenerweiterung at the organisation or a parent organisation', async () => {
            const person: PersonEntity = await createPerson();
            const schule: OrganisationEntity = await createAndPersistOrganisation(
                em,
                undefined,
                OrganisationsTyp.SCHULE,
            );
            const klasse: OrganisationEntity = await createAndPersistOrganisation(
                em,
                schule.id,
                OrganisationsTyp.KLASSE,
            );
            const rolle: RolleEntity = await createRolle(RollenArt.LERN);
            const pkAtSchule: PersonenkontextEntity = await createAndPersistPersonenkontext(
                em,
                person.id,
                rolle.id,
                schule.id,
            );
            const pkAtKlasse: PersonenkontextEntity = await createAndPersistPersonenkontext(
                em,
                person.id,
                rolle.id,
                klasse.id,
            );
            const serviceProvider: ServiceProvider<true> = await createAndPersistServiceProvider(em);
            await createRollenerweiterung(schule.id, rolle.id, serviceProvider.id);

            // force a fresh read, otherwise the already-managed service-provider entity would keep its excluded logo
            em.clear();
            const result: ErweiterterServiceProviderForPkId[] = await sut.findErweiterteServiceProviderByPersonId(
                person.id,
            );

            expect(result).toHaveLength(2);
            expect(result.map((r: ErweiterterServiceProviderForPkId) => r.pkId)).toEqual(
                expect.arrayContaining([pkAtSchule.id, pkAtKlasse.id]),
            );
            for (const r of result) {
                expect(r.serviceProvider.id).toBe(serviceProvider.id);
                expect(r.serviceProvider.keycloakClientId).toBe(serviceProvider.keycloakClientId);
                expect(r.serviceProvider.logo).toBeUndefined();
                expect(r.serviceProvider.logoMimeType).toBeUndefined();
            }
        });

        it('should return an empty array if no Rollenerweiterung applies to the person', async () => {
            const person: PersonEntity = await createPerson();
            const organisation: OrganisationEntity = await createAndPersistOrganisation(
                em,
                undefined,
                OrganisationsTyp.SCHULE,
            );
            const rolle: RolleEntity = await createRolle(RollenArt.LERN);
            await createAndPersistPersonenkontext(em, person.id, rolle.id, organisation.id);

            const result: ErweiterterServiceProviderForPkId[] = await sut.findErweiterteServiceProviderByPersonId(
                person.id,
            );

            expect(result).toEqual([]);
        });
    });
});
