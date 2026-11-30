import { faker } from '@faker-js/faker';
import { EntityManager, MikroORM } from '@mikro-orm/core';
import { Test, type TestingModule } from '@nestjs/testing';
import {
    ConfigTestModule,
    DatabaseTestModule,
    DEFAULT_TIMEOUT_FOR_TESTCONTAINERS,
} from '../../../../../test/utils/index.js';
import { createAndPersistOrganisation } from '../../../../../test/utils/organisation-test-helper.js';
import { createAndPersistServiceProvider } from '../../../../../test/utils/service-provider-test-helper.js';
import { type OrganisationID, type PersonID, type RolleID } from '../../../../shared/types/aggregate-ids.types.js';
import { OrganisationsTyp } from '../../../organisation/domain/organisation.enums.js';
import { type OrganisationEntity } from '../../../organisation/persistence/organisation.entity.js';
import type { ServiceProvider } from '../../../service-provider/domain/service-provider.js';
import { ServiceProviderEntity } from '../../../service-provider/repo/service-provider.entity.js';
import { type SchulconnexPushDelivery } from '../domain/schulconnex-push-delivery.js';
import { SchulconnexPushDeliveryEntity } from './schulconnex-push-delivery.entity.js';
import { SchulconnexPushDeliveryRepo } from './schulconnex-push-delivery.repo.js';
import { SchulconnexPushRegistryEntity } from './schulconnex-push-registry.entity.js';

describe('SchulconnexPushDeliveryRepo', () => {
    let module: TestingModule;
    let sut: SchulconnexPushDeliveryRepo;
    let orm: MikroORM;
    let em: EntityManager;

    let registryId: string;
    let otherRegistryId: string;

    async function createAndPersistRegistry(): Promise<SchulconnexPushRegistryEntity> {
        const serviceProvider: ServiceProvider<true> = await createAndPersistServiceProvider(em);
        const entity: SchulconnexPushRegistryEntity = em.create(SchulconnexPushRegistryEntity, {
            serviceProvider: em.getReference(ServiceProviderEntity, serviceProvider.id),
            baseUrl: faker.internet.url(),
        });
        await em.persist(entity).flush();

        return entity;
    }

    beforeAll(async () => {
        module = await Test.createTestingModule({
            imports: [ConfigTestModule, DatabaseTestModule.forRoot({ isDatabaseRequired: true })],
            providers: [SchulconnexPushDeliveryRepo],
        }).compile();
        sut = module.get(SchulconnexPushDeliveryRepo);
        orm = module.get(MikroORM);
        em = module.get(EntityManager);

        await DatabaseTestModule.setupDatabase(orm);
    }, DEFAULT_TIMEOUT_FOR_TESTCONTAINERS);

    afterAll(async () => {
        await orm.close();
        await module.close();
    });

    beforeEach(async () => {
        await em.nativeDelete(SchulconnexPushDeliveryEntity, {});
        await em.nativeDelete(SchulconnexPushRegistryEntity, {});
        registryId = (await createAndPersistRegistry()).id;
        otherRegistryId = (await createAndPersistRegistry()).id;
    });

    function createDelivery(
        overrides: Partial<Omit<SchulconnexPushDelivery, 'confirmed'>> = {},
    ): Omit<SchulconnexPushDelivery, 'confirmed'> {
        return {
            registryId,
            personId: faker.string.uuid(),
            personenkontextId: faker.string.uuid(),
            organisationId: faker.string.uuid(),
            rolleId: faker.string.uuid(),
            ...overrides,
        };
    }

    describe('addPending and findByRegistryAndPerson', () => {
        it('should record the deliveries as pending', async () => {
            const delivery: Omit<SchulconnexPushDelivery, 'confirmed'> = createDelivery();

            await sut.addPending([delivery]);

            await expect(sut.findByRegistryAndPerson(registryId, delivery.personId)).resolves.toEqual([
                { ...delivery, confirmed: false },
            ]);
        });

        it('should keep the state of existing deliveries', async () => {
            const delivery: Omit<SchulconnexPushDelivery, 'confirmed'> = createDelivery();
            await sut.addPending([delivery]);
            await sut.confirm(delivery);

            await sut.addPending([delivery]);

            await expect(sut.findByRegistryAndPerson(registryId, delivery.personId)).resolves.toEqual([
                { ...delivery, confirmed: true },
            ]);
        });

        it('should only find deliveries of the registry and person', async () => {
            const delivery: Omit<SchulconnexPushDelivery, 'confirmed'> = createDelivery();
            await sut.addPending([
                delivery,
                createDelivery({ personId: delivery.personId, registryId: otherRegistryId }),
                createDelivery(),
            ]);

            const result: SchulconnexPushDelivery[] = await sut.findByRegistryAndPerson(registryId, delivery.personId);

            expect(result).toEqual([{ ...delivery, confirmed: false }]);
        });

        it('should not insert anything for no deliveries', async () => {
            await sut.addPending([]);

            await expect(em.count(SchulconnexPushDeliveryEntity, {})).resolves.toBe(0);
        });
    });

    describe('confirm', () => {
        it('should only confirm the delivery of the registry', async () => {
            const delivery: Omit<SchulconnexPushDelivery, 'confirmed'> = createDelivery();
            const otherDelivery: Omit<SchulconnexPushDelivery, 'confirmed'> = {
                ...delivery,
                registryId: otherRegistryId,
            };
            await sut.addPending([delivery, otherDelivery]);

            await sut.confirm(delivery);

            await expect(sut.findByRegistryAndPerson(registryId, delivery.personId)).resolves.toEqual([
                { ...delivery, confirmed: true },
            ]);
            await expect(sut.findByRegistryAndPerson(otherRegistryId, delivery.personId)).resolves.toEqual([
                { ...otherDelivery, confirmed: false },
            ]);
        });

        it('should re-create a delivery that was removed in the meantime as confirmed', async () => {
            const delivery: Omit<SchulconnexPushDelivery, 'confirmed'> = createDelivery();
            await sut.addPending([delivery]);
            await sut.remove(registryId, [delivery.personenkontextId]);

            await sut.confirm(delivery);

            await expect(sut.findByRegistryAndPerson(registryId, delivery.personId)).resolves.toEqual([
                { ...delivery, confirmed: true },
            ]);
        });
    });

    describe('markPending', () => {
        it('should only mark the given deliveries of the registry as pending', async () => {
            const personId: PersonID = faker.string.uuid();
            const marked: Omit<SchulconnexPushDelivery, 'confirmed'> = createDelivery({ personId });
            const kept: Omit<SchulconnexPushDelivery, 'confirmed'> = createDelivery({ personId });
            const otherRegistryDelivery: Omit<SchulconnexPushDelivery, 'confirmed'> = {
                ...marked,
                registryId: otherRegistryId,
            };
            await Promise.all(
                [marked, kept, otherRegistryDelivery].map((delivery: Omit<SchulconnexPushDelivery, 'confirmed'>) =>
                    sut.confirm(delivery),
                ),
            );

            await sut.markPending(registryId, [marked.personenkontextId]);

            await expect(sut.findByRegistryAndPerson(registryId, personId)).resolves.toEqual(
                expect.arrayContaining([
                    { ...marked, confirmed: false },
                    { ...kept, confirmed: true },
                ]),
            );
            await expect(sut.findByRegistryAndPerson(otherRegistryId, personId)).resolves.toEqual([
                { ...otherRegistryDelivery, confirmed: true },
            ]);
        });
    });

    describe('remove', () => {
        it('should only remove the given deliveries of the registry', async () => {
            const personId: PersonID = faker.string.uuid();
            const removed: Omit<SchulconnexPushDelivery, 'confirmed'> = createDelivery({ personId });
            const kept: Omit<SchulconnexPushDelivery, 'confirmed'> = createDelivery({ personId });
            const otherRegistryDelivery: Omit<SchulconnexPushDelivery, 'confirmed'> = {
                ...removed,
                registryId: otherRegistryId,
            };
            await sut.addPending([removed, kept, otherRegistryDelivery]);

            await sut.remove(registryId, [removed.personenkontextId]);

            await expect(sut.findByRegistryAndPerson(registryId, personId)).resolves.toEqual([
                { ...kept, confirmed: false },
            ]);
            await expect(sut.findByRegistryAndPerson(otherRegistryId, personId)).resolves.toHaveLength(1);
        });

        it('should not remove anything for no ids', async () => {
            await sut.addPending([createDelivery()]);

            await sut.remove(registryId, []);

            await expect(em.count(SchulconnexPushDeliveryEntity, {})).resolves.toBe(1);
        });
    });

    describe('findPersonIdsWithRolleInOrganisationTree', () => {
        const rolleId: RolleID = faker.string.uuid();
        let land: OrganisationEntity;
        let schule: OrganisationEntity;
        let klasse: OrganisationEntity;
        let otherSchule: OrganisationEntity;

        beforeEach(async () => {
            land = await createAndPersistOrganisation(em, undefined, OrganisationsTyp.LAND);
            schule = await createAndPersistOrganisation(em, land.id, OrganisationsTyp.SCHULE);
            klasse = await createAndPersistOrganisation(em, schule.id, OrganisationsTyp.KLASSE);
            otherSchule = await createAndPersistOrganisation(em, land.id, OrganisationsTyp.SCHULE);
        });

        function deliveryAt(
            personId: PersonID,
            organisationId: OrganisationID,
            overrides: Partial<Omit<SchulconnexPushDelivery, 'confirmed'>> = {},
        ): Omit<SchulconnexPushDelivery, 'confirmed'> {
            return createDelivery({ personId, organisationId, rolleId, ...overrides });
        }

        it('should find distinct persons with deliveries for the rolle at the organisation or below it', async () => {
            const [personA, personB, personC, personD, personE, personF]: PersonID[] = [
                '00000000-0000-4000-8000-00000000000a',
                '00000000-0000-4000-8000-00000000000b',
                '00000000-0000-4000-8000-00000000000c',
                '00000000-0000-4000-8000-00000000000d',
                '00000000-0000-4000-8000-00000000000e',
                '00000000-0000-4000-8000-00000000000f',
            ] as PersonID[];
            await sut.addPending([
                deliveryAt(personB!, schule.id),
                deliveryAt(personB!, klasse.id),
                deliveryAt(personA!, klasse.id),
                deliveryAt(personC!, land.id),
                deliveryAt(personD!, otherSchule.id),
                deliveryAt(personE!, schule.id, { rolleId: faker.string.uuid() }),
                deliveryAt(personF!, schule.id, { registryId: otherRegistryId }),
            ]);

            const result: PersonID[] = await sut.findPersonIdsWithRolleInOrganisationTree(
                [registryId],
                schule.id,
                rolleId,
                10,
            );

            expect(result).toEqual([personA, personB]);
        });

        it('should page through the persons', async () => {
            const personIds: PersonID[] = [
                '00000000-0000-4000-8000-000000000001',
                '00000000-0000-4000-8000-000000000002',
                '00000000-0000-4000-8000-000000000003',
            ] as PersonID[];
            await sut.addPending(personIds.map((personId: PersonID) => deliveryAt(personId, schule.id)));

            const firstPage: PersonID[] = await sut.findPersonIdsWithRolleInOrganisationTree(
                [registryId, otherRegistryId],
                land.id,
                rolleId,
                2,
            );
            const secondPage: PersonID[] = await sut.findPersonIdsWithRolleInOrganisationTree(
                [registryId, otherRegistryId],
                land.id,
                rolleId,
                2,
                firstPage.at(-1),
            );

            expect(firstPage).toEqual(personIds.slice(0, 2));
            expect(secondPage).toEqual(personIds.slice(2));
        });

        it('should return no persons without registries', async () => {
            await sut.addPending([deliveryAt(faker.string.uuid(), schule.id)]);

            const result: PersonID[] = await sut.findPersonIdsWithRolleInOrganisationTree([], schule.id, rolleId, 10);

            expect(result).toEqual([]);
        });
    });
});
