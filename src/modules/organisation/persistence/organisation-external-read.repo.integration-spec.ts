import { faker } from '@faker-js/faker';
import { MikroORM } from '@mikro-orm/core';
import { EntityManager } from '@mikro-orm/postgresql';
import { Test, type TestingModule } from '@nestjs/testing';
import {
    ConfigTestModule,
    DatabaseTestModule,
    DEFAULT_TIMEOUT_FOR_TESTCONTAINERS,
} from '../../../../test/utils/index.js';
import { OrganisationsTyp } from '../domain/organisation.enums.js';
import { OrganisationsbeziehungsTyp } from '../domain/organisationsbeziehungs-typ.enum.js';
import { OrganisationEntity } from './organisation.entity.js';
import { OrganisationExternalReadRepo } from './organisation-external-read.repo.js';
import { OrganisationsbeziehungEntity } from './organisationsbeziehung.entity.js';

describe('OrganisationExternalReadRepo', () => {
    let module: TestingModule;
    let sut: OrganisationExternalReadRepo;
    let orm: MikroORM;
    let em: EntityManager;

    beforeAll(async () => {
        module = await Test.createTestingModule({
            imports: [ConfigTestModule, DatabaseTestModule.forRoot({ isDatabaseRequired: true })],
            providers: [OrganisationExternalReadRepo],
        }).compile();

        sut = module.get(OrganisationExternalReadRepo);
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

    async function createOrganisationEntity(
        typ: OrganisationsTyp,
        administriertVon?: string,
        kennung?: string,
    ): Promise<string> {
        const entity: OrganisationEntity = em.create(OrganisationEntity, {
            id: faker.string.uuid(),
            name: faker.lorem.word(),
            typ,
            administriertVon,
            kennung,
            itslearningEnabled: false,
        });
        await em.persist(entity).flush();

        return entity.id;
    }

    async function createOrganisationsbeziehung(
        quellId: string,
        zielId: string,
        typ: OrganisationsbeziehungsTyp,
    ): Promise<void> {
        await em
            .persist(
                em.create(OrganisationsbeziehungEntity, {
                    quellOrganisationId: quellId,
                    zielOrganisationId: zielId,
                    typ,
                }),
            )
            .flush();
    }

    it('should return an empty array when no Behoerden are given', async () => {
        const result: string[] = await sut.findSchulKennungenVonBehoerden([]);

        expect(result).toEqual([]);
    });

    it('should return only Schulen with a SCHULAUFSICHT relation to the given Behoerde', async () => {
        const behoerdeId: string = await createOrganisationEntity(OrganisationsTyp.BEHOERDE);
        const andereBehoerdeId: string = await createOrganisationEntity(OrganisationsTyp.BEHOERDE);
        const schuleId: string = await createOrganisationEntity(OrganisationsTyp.SCHULE, undefined, '1111111');
        const andereSchuleId: string = await createOrganisationEntity(OrganisationsTyp.SCHULE, undefined, '2222222');
        await createOrganisationsbeziehung(schuleId, behoerdeId, OrganisationsbeziehungsTyp.SCHULAUFSICHT);
        await createOrganisationsbeziehung(andereSchuleId, andereBehoerdeId, OrganisationsbeziehungsTyp.SCHULAUFSICHT);

        const result: string[] = await sut.findSchulKennungenVonBehoerden([behoerdeId]);

        expect(result).toEqual(['1111111']);
    });

    it('should include Schulen assigned to a Behoerde below the given Behoerde', async () => {
        const behoerdeId: string = await createOrganisationEntity(OrganisationsTyp.BEHOERDE);
        const unterBehoerdeId: string = await createOrganisationEntity(OrganisationsTyp.BEHOERDE, behoerdeId);
        const schuleId: string = await createOrganisationEntity(OrganisationsTyp.SCHULE, undefined, '1111111');
        await createOrganisationsbeziehung(schuleId, unterBehoerdeId, OrganisationsbeziehungsTyp.SCHULAUFSICHT);

        const result: string[] = await sut.findSchulKennungenVonBehoerden([behoerdeId]);

        expect(result).toEqual(['1111111']);
    });

    it('should combine both paths across Behoerden and return each non-empty school kennung once', async () => {
        const first: string = await createOrganisationEntity(OrganisationsTyp.BEHOERDE);
        const second: string = await createOrganisationEntity(OrganisationsTyp.BEHOERDE);
        const traeger: string = await createOrganisationEntity(OrganisationsTyp.TRAEGER, first, '3333333');
        await createOrganisationEntity(OrganisationsTyp.SCHULE, traeger, '1111111');
        await createOrganisationEntity(OrganisationsTyp.SCHULE, first);
        await createOrganisationEntity(OrganisationsTyp.SCHULE, first, '');
        const schule: string = await createOrganisationEntity(OrganisationsTyp.SCHULE, second, '2222222');
        await createOrganisationsbeziehung(schule, first, OrganisationsbeziehungsTyp.SCHULAUFSICHT);
        await createOrganisationEntity(OrganisationsTyp.SCHULE, second, '4444444');

        const result: string[] = await sut.findSchulKennungenVonBehoerden([first, second]);

        expect(result.sort()).toEqual(['1111111', '2222222', '4444444']);
    });

    it('should ignore other relation types and organisations that are not Schulen', async () => {
        const behoerdeId: string = await createOrganisationEntity(OrganisationsTyp.BEHOERDE);
        const schuleId: string = await createOrganisationEntity(OrganisationsTyp.SCHULE, undefined, '1111111');
        const traegerId: string = await createOrganisationEntity(OrganisationsTyp.TRAEGER, undefined, '2222222');
        await createOrganisationsbeziehung(schuleId, behoerdeId, OrganisationsbeziehungsTyp.SCHULTRAEGER);
        await createOrganisationsbeziehung(traegerId, behoerdeId, OrganisationsbeziehungsTyp.SCHULAUFSICHT);

        const result: string[] = await sut.findSchulKennungenVonBehoerden([behoerdeId]);

        expect(result).toEqual([]);
    });
});
