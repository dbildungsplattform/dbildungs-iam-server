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
import { Person } from '../domain/person.js';
import { PersonExternalReadRepo } from './person-external-read.repo.js';
import { PersonEntity } from './person.entity.js';
import { mapAggregateToData } from './person.repository.js';

describe('PersonExternalReadRepo', () => {
    let module: TestingModule;
    let sut: PersonExternalReadRepo;
    let orm: MikroORM;
    let em: EntityManager;

    beforeAll(async () => {
        module = await Test.createTestingModule({
            imports: [ConfigTestModule, DatabaseTestModule.forRoot({ isDatabaseRequired: true })],
            providers: [PersonExternalReadRepo],
        }).compile();

        sut = module.get(PersonExternalReadRepo);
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

    describe('findByKeycloakUserId', () => {
        it('should return the person with the given keycloakUserId', async () => {
            const keycloakUserId: string = faker.string.uuid();
            const personEntity: PersonEntity = em.create(
                PersonEntity,
                mapAggregateToData(DoFactory.createPerson(false, { keycloakUserId })),
            );
            await em.persist(personEntity).flush();

            const result: Option<Person<true>> = await sut.findByKeycloakUserId(keycloakUserId);

            expect(result).toBeInstanceOf(Person);
            expect(result).toMatchObject({
                id: personEntity.id,
                vorname: personEntity.vorname,
                familienname: personEntity.familienname,
                keycloakUserId,
            });
        });

        it('should return null if no person has the given keycloakUserId', async () => {
            const result: Option<Person<true>> = await sut.findByKeycloakUserId(faker.string.uuid());

            expect(result).toBeNull();
        });
    });
});
