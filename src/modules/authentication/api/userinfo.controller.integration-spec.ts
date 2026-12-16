import { faker } from '@faker-js/faker';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { UnauthorizedException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { type Request } from 'express';
import { createMock, type DeepMocked } from '../../../../test/utils/createMock.js';
import { DoFactory } from '../../../../test/utils/do-factory.js';
import { MissingPermissionsError } from '../../../shared/error/index.js';
import { Ok } from '../../../shared/util/result.js';
import { OrganisationsTyp } from '../../organisation/domain/organisation.enums.js';
import { type Organisation } from '../../organisation/domain/organisation.js';
import { OrganisationRepository } from '../../organisation/persistence/organisation.repository.js';
import { type Person } from '../../person/domain/person.js';
import { PersonRepository } from '../../person/persistence/person.repository.js';
import {
    DBiamPersonenkontextRepo,
    type ExternalPkData,
} from '../../personenkontext/persistence/dbiam-personenkontext.repo.js';
import { RollenArt } from '../../rolle/domain/rolle.enums.js';
import { EmailResolverService } from '../../email-resolver/domain/email-resolver.service.js';
import { UserExternaldataService } from '../domain/user-externaldata.service.js';
import { UserExternalDataUserinfoResponse } from './externaldata/user-externaldata-userinfo.response.js';
import { UserinfoController } from './userinfo.controller.js';

describe('UserinfoController', () => {
    let module: TestingModule;
    let sut: UserinfoController;
    let personRepoMock: DeepMocked<PersonRepository>;
    let dbiamPersonenkontextRepoMock: DeepMocked<DBiamPersonenkontextRepo>;
    let organisationRepoMock: DeepMocked<OrganisationRepository>;
    let emailResolverServiceMock: DeepMocked<EmailResolverService>;
    let cacheManagerMock: { get: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn> };

    beforeAll(async () => {
        module = await Test.createTestingModule({
            providers: [
                UserinfoController,
                UserExternaldataService,
                { provide: PersonRepository, useValue: createMock(PersonRepository) },
                { provide: DBiamPersonenkontextRepo, useValue: createMock(DBiamPersonenkontextRepo) },
                { provide: OrganisationRepository, useValue: createMock(OrganisationRepository) },
                { provide: EmailResolverService, useValue: createMock(EmailResolverService) },
                { provide: CACHE_MANAGER, useValue: { get: vi.fn(), set: vi.fn() } },
            ],
        }).compile();

        sut = module.get(UserinfoController);
        personRepoMock = module.get(PersonRepository);
        dbiamPersonenkontextRepoMock = module.get(DBiamPersonenkontextRepo);
        organisationRepoMock = module.get(OrganisationRepository);
        emailResolverServiceMock = module.get(EmailResolverService);
        cacheManagerMock = module.get(CACHE_MANAGER);
    });

    afterEach(() => {
        vi.resetAllMocks();
    });

    afterAll(async () => {
        await module.close();
    });

    const createRequest = (user?: { sub?: string; azp?: string; access_token?: string }): Request =>
        ({ user: { access_token: faker.string.alphanumeric(32), ...user } }) as unknown as Request;

    const createPkExternalData = (keycloakClientId: string): ExternalPkData => ({
        pkId: faker.string.uuid(),
        rolleId: faker.string.uuid(),
        rollenart: RollenArt.LEHR,
        kennung: 'pk-kennung',
        organisationId: faker.string.uuid(),
        organisationTyp: OrganisationsTyp.SCHULE,
        serviceProvider: [DoFactory.createServiceProvider(true, { keycloakClientId })],
    });

    it('should be defined', () => {
        expect(sut).toBeDefined();
    });

    it('should throw UnauthorizedException when the token has no azp claim', async () => {
        const request: Request = createRequest({ sub: faker.string.uuid() });

        await expect(sut.getUserinfo(request)).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('should serve the cached result for the same access token without querying again', async () => {
        const keycloakSub: string = faker.string.uuid();
        const keycloakClientId: string = faker.string.alphanumeric(10);
        const accessToken: string = faker.string.alphanumeric(64);
        const person: Person<true> = DoFactory.createPerson(true, { keycloakUserId: keycloakSub });
        const cacheStore: Map<string, unknown> = new Map();
        cacheManagerMock.get.mockImplementation((key: string) => cacheStore.get(key));
        cacheManagerMock.set.mockImplementation((key: string, value: unknown) => {
            cacheStore.set(key, value);
            return true;
        });

        personRepoMock.findByKeycloakUserId.mockResolvedValueOnce(person);
        dbiamPersonenkontextRepoMock.findExternalPkData.mockResolvedValueOnce([createPkExternalData(keycloakClientId)]);
        dbiamPersonenkontextRepoMock.findErweiterteSPByPersonId.mockResolvedValueOnce([]);
        emailResolverServiceMock.findEmailBySpshPersonAsEmailAddressResponse.mockResolvedValue(Ok(undefined));
        const request: Request = createRequest({ sub: keycloakSub, azp: keycloakClientId, access_token: accessToken });

        const first: UserExternalDataUserinfoResponse = await sut.getUserinfo(request);
        const second: UserExternalDataUserinfoResponse = await sut.getUserinfo(request);

        expect(second.personId).toEqual(first.personId);
        expect(second.sub).toEqual(keycloakSub);
        expect(personRepoMock.findByKeycloakUserId).toHaveBeenCalledTimes(1);
        expect(cacheManagerMock.set).toHaveBeenCalledTimes(1);
    });

    it('should not use the raw access token as cache key', async () => {
        const keycloakSub: string = faker.string.uuid();
        const keycloakClientId: string = faker.string.alphanumeric(10);
        const accessToken: string = faker.string.alphanumeric(64);
        personRepoMock.findByKeycloakUserId.mockResolvedValueOnce(
            DoFactory.createPerson(true, { keycloakUserId: keycloakSub }),
        );
        dbiamPersonenkontextRepoMock.findExternalPkData.mockResolvedValueOnce([createPkExternalData(keycloakClientId)]);
        dbiamPersonenkontextRepoMock.findErweiterteSPByPersonId.mockResolvedValueOnce([]);
        emailResolverServiceMock.findEmailBySpshPersonAsEmailAddressResponse.mockResolvedValueOnce(Ok(undefined));

        await sut.getUserinfo(createRequest({ sub: keycloakSub, azp: keycloakClientId, access_token: accessToken }));

        const cacheKey: string = cacheManagerMock.set.mock.calls[0]?.[0] as string;
        expect(cacheKey).toMatch(/^userinfo:[0-9a-f]{64}$/);
        expect(cacheKey).not.toContain(accessToken);
    });

    it('should return the permissions of the user including the schools of permitted Behoerden', async () => {
        const keycloakSub: string = faker.string.uuid();
        const keycloakClientId: string = faker.string.alphanumeric(10);
        const person: Person<true> = DoFactory.createPerson(true, { keycloakUserId: keycloakSub });
        const behoerde: Organisation<true> = DoFactory.createOrganisation(true, { typ: OrganisationsTyp.BEHOERDE });
        const schule: Organisation<true> = DoFactory.createOrganisation(true, {
            typ: OrganisationsTyp.SCHULE,
            kennung: 'schule-kennung',
        });
        const pkExternalData: ExternalPkData = {
            pkId: faker.string.uuid(),
            rolleId: faker.string.uuid(),
            rollenart: RollenArt.LEHR,
            kennung: 'pk-kennung',
            organisationId: behoerde.id,
            organisationTyp: OrganisationsTyp.BEHOERDE,
            serviceProvider: [DoFactory.createServiceProvider(true, { keycloakClientId })],
        };

        personRepoMock.findByKeycloakUserId.mockResolvedValueOnce(person);
        dbiamPersonenkontextRepoMock.findExternalPkData.mockResolvedValueOnce([pkExternalData]);
        dbiamPersonenkontextRepoMock.findErweiterteSPByPersonId.mockResolvedValueOnce([]);
        organisationRepoMock.findChildOrgasForIds.mockResolvedValueOnce([behoerde, schule]);
        organisationRepoMock.findSchulenMitSchulaufsichtVonBehoerden.mockResolvedValueOnce([]);
        emailResolverServiceMock.findEmailBySpshPersonAsEmailAddressResponse.mockResolvedValueOnce(Ok(undefined));

        const result: UserExternalDataUserinfoResponse = await sut.getUserinfo(
            createRequest({ sub: keycloakSub, azp: keycloakClientId }),
        );

        expect(result).toBeInstanceOf(UserExternalDataUserinfoResponse);
        expect(result.sub).toEqual(keycloakSub);
        expect(result.personId).toEqual(person.id);
        expect(result.personenkontexte).toEqual([{ dstNr: 'pk-kennung', rolleId: pkExternalData.rolleId }]);
        expect(result.dienststellenNummern).toEqual(['pk-kennung', 'schule-kennung']);
        expect(emailResolverServiceMock.findEmailBySpshPersonAsEmailAddressResponse).toHaveBeenCalledWith(person.id);
    });

    it('should throw MissingPermissionsError when the user has no permission for the azp', async () => {
        const keycloakSub: string = faker.string.uuid();
        const person: Person<true> = DoFactory.createPerson(true, { keycloakUserId: keycloakSub });

        personRepoMock.findByKeycloakUserId.mockResolvedValueOnce(person);
        dbiamPersonenkontextRepoMock.findExternalPkData.mockResolvedValueOnce([]);
        dbiamPersonenkontextRepoMock.findErweiterteSPByPersonId.mockResolvedValueOnce([]);

        await expect(
            sut.getUserinfo(createRequest({ sub: keycloakSub, azp: faker.string.alphanumeric(10) })),
        ).rejects.toBeInstanceOf(MissingPermissionsError);
        expect(cacheManagerMock.set).not.toHaveBeenCalled();
    });
});
