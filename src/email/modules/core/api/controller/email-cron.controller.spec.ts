import { HttpStatus, type INestApplication } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { type App } from 'supertest/types.js';
import { vi } from 'vitest';
import { createMock, type DeepMocked } from '../../../../../../test/utils/createMock.js';
import { ClassLogger } from '../../../../../core/logging/class-logger.js';
import { EmailAppConfig } from '../../../../../shared/config/email-app.config.js';
import { InternalCommunicationApiKeyStrategy } from '../../../../passport/internalcommunicationapikey.strategy.js';
import { CronDeleteEmailsAddressesService } from '../../domain/cron-delete-email-addresses.service.js';
import { EmailCronController } from './email-cron.controller.js';

describe('EmailCronController', () => {
    const apiKey: string = 'test-api-key';
    const endpoint: string = '/api/cron/delete';
    let app: INestApplication<App>;
    let emailCronController: EmailCronController;
    let cronDeleteEmailsAddressesService: DeepMocked<CronDeleteEmailsAddressesService>;
    let loggerMock: DeepMocked<ClassLogger>;

    beforeAll(async () => {
        const module: TestingModule = await Test.createTestingModule({
            imports: [PassportModule.register({ defaultStrategy: ['api-key'] })],
            controllers: [EmailCronController],
            providers: [
                {
                    provide: EmailAppConfig,
                    useValue: { HEADER_API_KEY: { INTERNAL_COMMUNICATION_API_KEY: apiKey } },
                },
                InternalCommunicationApiKeyStrategy,
                { provide: CronDeleteEmailsAddressesService, useValue: createMock(CronDeleteEmailsAddressesService) },
                { provide: ClassLogger, useValue: createMock(ClassLogger) },
            ],
        }).compile();

        app = module.createNestApplication<INestApplication<App>>();
        app.setGlobalPrefix('api');
        await app.init();

        emailCronController = module.get(EmailCronController);
        cronDeleteEmailsAddressesService = module.get(CronDeleteEmailsAddressesService);
        loggerMock = module.get(ClassLogger);
    });

    afterAll(async () => {
        await app.close();
    });

    beforeEach(() => {
        vi.resetAllMocks();
    });

    describe('DELETE /api/cron/delete', () => {
        it('should reject requests without an API key', async () => {
            await request(app.getHttpServer()).delete(endpoint).expect(HttpStatus.UNAUTHORIZED);

            expect(cronDeleteEmailsAddressesService.deleteEmailAddresses).not.toHaveBeenCalled();
        });

        it('should reject requests with an invalid API key', async () => {
            await request(app.getHttpServer())
                .delete(endpoint)
                .set('api-key', 'invalid-key')
                .expect(HttpStatus.UNAUTHORIZED);

            expect(cronDeleteEmailsAddressesService.deleteEmailAddresses).not.toHaveBeenCalled();
        });

        it('should start deletion with a valid API key', async () => {
            cronDeleteEmailsAddressesService.deleteEmailAddresses.mockResolvedValue(undefined);

            await request(app.getHttpServer()).delete(endpoint).set('api-key', apiKey).expect(HttpStatus.OK);

            expect(cronDeleteEmailsAddressesService.deleteEmailAddresses).toHaveBeenCalledOnce();
        });
    });

    describe('findEmailAddress', () => {
        it('should successfully call deleteEmails', () => {
            cronDeleteEmailsAddressesService.deleteEmailAddresses.mockResolvedValue(undefined);
            const result: void = emailCronController.deleteEmails();
            expect(result).toEqual(undefined);
        });

        it('should catch and log unexpected error from deleteEmails', async () => {
            cronDeleteEmailsAddressesService.deleteEmailAddresses.mockRejectedValue(new Error('Unexpected Error'));
            const result: void = emailCronController.deleteEmails();
            await Promise.resolve();
            expect(result).toEqual(undefined);

            expect(loggerMock.logUnknownAsError).toHaveBeenCalledWith(
                expect.stringContaining('Unexpected Error during deleteEmailAddresses'),
                expect.any(Error),
            );
        });
    });
});
