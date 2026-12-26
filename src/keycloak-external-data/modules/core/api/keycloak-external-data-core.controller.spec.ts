import { CacheModule } from '@nestjs/cache-manager';
import { Test, type TestingModule } from '@nestjs/testing';
import { createMock, type DeepMocked } from '../../../../../test/utils/createMock.js';
import {
    UserExternaldataService,
    type UserExternalData,
} from '../../../../modules/authentication/domain/user-externaldata.service.js';
import { type UserExternalDataV2Response } from '../../../../modules/authentication/api/externaldata/user-externaldata-v2.response.js';
import { EntityNotFoundError } from '../../../../shared/error/entity-not-found.error.js';
import { Err, Ok } from '../../../../shared/util/result.js';
import { KeycloakExternalDataCoreController } from './keycloak-external-data-core.controller.js';

describe('KeycloakExternalDataCoreController', () => {
    let controller: KeycloakExternalDataCoreController;
    let service: DeepMocked<UserExternaldataService>;
    let module: TestingModule;

    beforeEach(async () => {
        service = createMock(UserExternaldataService);
        module = await Test.createTestingModule({
            imports: [CacheModule.register()],
            controllers: [KeycloakExternalDataCoreController],
            providers: [{ provide: UserExternaldataService, useValue: service }],
        }).compile();

        controller = module.get(KeycloakExternalDataCoreController);
    });

    afterEach(async () => {
        await module.close();
    });

    it('forwards the requested email option and maps the service response', async () => {
        const externalData: UserExternalData = {
            personId: 'person-id',
            vorname: 'Test',
            nachname: 'Person',
            personenkontexte: [{ dstNr: '12345', rolleId: 'rolle-id' }],
            emailAdresse: 'test@example.org',
        };
        service.getExternalData.mockResolvedValue(Ok(externalData));

        const response: UserExternalDataV2Response = await controller.getExternalDataV2({
            sub: 'keycloak-sub',
            keycloakClientId: 'client-id',
            includeEmailAddress: true,
        });

        expect(service.getExternalData).toHaveBeenCalledWith('keycloak-sub', 'client-id', true);
        expect(response).toEqual({ ...externalData, dienststellenNummern: ['12345'] });
    });

    it('does not request email data when the option is omitted', async () => {
        service.getExternalData.mockResolvedValue(
            Ok({ personId: 'person-id', vorname: 'Test', nachname: 'Person', personenkontexte: [] }),
        );

        await controller.getExternalDataV2({ sub: 'keycloak-sub', keycloakClientId: 'client-id' });

        expect(service.getExternalData).toHaveBeenCalledWith('keycloak-sub', 'client-id', false);
    });

    it('propagates domain errors from the service', async () => {
        const error: EntityNotFoundError = new EntityNotFoundError('Person', 'keycloak-sub');
        service.getExternalData.mockResolvedValue(Err(error));

        await expect(controller.getExternalDataV2({ sub: 'keycloak-sub', keycloakClientId: 'client-id' })).rejects.toBe(
            error,
        );
    });
});
