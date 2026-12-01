import { MikroORM } from '@mikro-orm/core';
import { EntityManager } from '@mikro-orm/postgresql';
import { CACHE_MODULE_OPTIONS } from '@nestjs/cache-manager';
import { type INestApplication, type INestApplicationContext, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { readFileSync } from 'node:fs';
import request, { type Response } from 'supertest';
import { type App } from 'supertest/types.js';
import { createMock } from '../../test/utils/createMock.js';
import { ClassLogger } from '../core/logging/class-logger.js';
import { UserExternaldataService } from '../modules/authentication/domain/user-externaldata.service.js';
import { EmailResolverService } from '../modules/email-microservice/domain/email-resolver.service.js';
import { PersonExternalDataRepo } from '../modules/person/persistence/person-external-data.repo.js';
import { PersonenkontextExternalDataRepo } from '../modules/personenkontext/persistence/personenkontext-external-data.repo.js';
import { KeycloakExternalDataAppConfig } from '../shared/config/keycloak-external-data-app.config.js';
import { type DomainError } from '../shared/error/domain.error.js';
import { EntityNotFoundError } from '../shared/error/entity-not-found.error.js';
import { MissingPermissionsError } from '../shared/error/missing-permissions.error.js';
import { MultipleRollenartenError } from '../shared/error/multiple-rollenarten.error.js';
import { Err } from '../shared/util/result.js';
import { RollenArt } from '../modules/rolle/domain/rolle.enums.js';
import { KeycloakExternalDataModule } from './keycloak-external-data.module.js';
import { KeycloakExternalDataCoreModule } from './modules/core/keycloak-external-data-core.module.js';
import { KeycloakExternalDataCoreController } from './modules/core/api/keycloak-external-data-core.controller.js';

vi.mock('../shared/config/config.loader.js', () => ({
    loadConfigFiles: (): never => {
        throw new Error('The keycloak-external-data microservice must not load the backend configuration');
    },
    loadKeycloakExternalDataAppConfigFiles: (): KeycloakExternalDataAppConfig =>
        plainToInstance(
            KeycloakExternalDataAppConfig,
            JSON.parse(readFileSync('./test/keycloak-external-data-config.test.json', 'utf8')),
        ),
}));

describe('KeycloakExternalDataModule', () => {
    let module: TestingModule;

    beforeAll(async () => {
        module = await Test.createTestingModule({
            imports: [KeycloakExternalDataModule],
        })
            .overrideProvider(MikroORM)
            .useValue(createMock(MikroORM, { em: createMock(EntityManager) }))
            .overrideProvider(CACHE_MODULE_OPTIONS)
            .useValue({})
            .overrideProvider(ClassLogger)
            .useValue(createMock(ClassLogger))
            .compile();
    });

    afterAll(async () => {
        await module?.close();
    });

    it('resolves the external-data controller and its slim dependencies within the core module', () => {
        const coreModule: INestApplicationContext = module.select(KeycloakExternalDataCoreModule);

        expect(coreModule.get(KeycloakExternalDataCoreController, { strict: true })).toBeInstanceOf(
            KeycloakExternalDataCoreController,
        );
        expect(coreModule.get(UserExternaldataService, { strict: true })).toBeInstanceOf(UserExternaldataService);
        expect(coreModule.get(PersonExternalDataRepo, { strict: true })).toBeInstanceOf(PersonExternalDataRepo);
        expect(coreModule.get(PersonenkontextExternalDataRepo, { strict: true })).toBeInstanceOf(
            PersonenkontextExternalDataRepo,
        );
        expect(coreModule.get(EmailResolverService, { strict: true })).toBeInstanceOf(EmailResolverService);
    });

    it('does not load backend-only configuration', () => {
        const configService: ConfigService = module.get(ConfigService);

        expect(configService.get('KEYCLOAK')).toBeUndefined();
        expect(configService.get('KAFKA')).toBeUndefined();
    });

    it('uses the microservice settings for legacy configuration consumers', () => {
        const configService: ConfigService = module.get(ConfigService);
        const config: KeycloakExternalDataAppConfig = module.get(KeycloakExternalDataAppConfig);

        expect(configService.getOrThrow('EMAIL_MICROSERVICE')).toEqual(config.EMAIL_MICROSERVICE);
        expect(configService.getOrThrow('HEADER_API_KEY')).toEqual(config.HEADER_API_KEY);
        expect(configService.getOrThrow('DB')).toEqual(config.DB);
    });

    describe('HTTP error handling', () => {
        let app: INestApplication;

        beforeAll(async () => {
            app = module.createNestApplication();
            app.enableVersioning({ type: VersioningType.URI });
            await app.init();
        });

        afterAll(async () => {
            await app?.close();
        });

        it('rejects requests without a valid api key', async () => {
            const response: Response = await request(app.getHttpServer() as App)
                .post('/v2/externaldata')
                .set('api-key', 'wrong-api-key')
                .send({ sub: 'sub-unauthorized', keycloakClientId: 'client-id' });

            expect(response.status).toBe(401);
        });

        it.each([
            { name: 'EntityNotFoundError', error: new EntityNotFoundError('Person', 'sub'), expectedStatus: 404 },
            {
                name: 'MissingPermissionsError',
                error: new MissingPermissionsError('no permission'),
                expectedStatus: 404,
            },
            {
                name: 'MultipleRollenartenError',
                error: new MultipleRollenartenError([RollenArt.LEHR, RollenArt.LERN]),
                expectedStatus: 400,
            },
        ])(
            'maps $name to HTTP $expectedStatus',
            async ({ error, expectedStatus }: { error: DomainError; expectedStatus: number }) => {
                vi.spyOn(module.get(UserExternaldataService), 'getExternalData').mockResolvedValueOnce(Err(error));

                const response: Response = await request(app.getHttpServer() as App)
                    .post('/v2/externaldata')
                    .set('api-key', 'api-key')
                    .send({ sub: `sub-${error.code}`, keycloakClientId: 'client-id' });

                expect(response.status).toBe(expectedStatus);
            },
        );
    });
});
