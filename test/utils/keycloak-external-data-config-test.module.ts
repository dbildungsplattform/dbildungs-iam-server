import { Global, Module } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { readFileSync } from 'fs';

import { DbConfig, KeycloakExternalDataAppConfig } from '../../src/shared/config/index.js';
import { LoggingConfig } from '../../src/shared/config/logging.config.js';

@Global()
@Module({
    providers: [
        {
            provide: KeycloakExternalDataAppConfig,
            useValue: plainToInstance(
                KeycloakExternalDataAppConfig,
                JSON.parse(readFileSync('./test/keycloak-external-data-config.test.json', { encoding: 'utf-8' })),
            ),
        },
        {
            provide: LoggingConfig,
            useFactory: (config: KeycloakExternalDataAppConfig): LoggingConfig => config.LOGGING,
            inject: [KeycloakExternalDataAppConfig],
        },
        {
            provide: DbConfig,
            useFactory: (config: KeycloakExternalDataAppConfig): DbConfig => config.DB,
            inject: [KeycloakExternalDataAppConfig],
        },
    ],
    exports: [KeycloakExternalDataAppConfig, LoggingConfig, DbConfig],
})
export class KeycloakExternalDataConfigTestModule {}
