import { ReflectMetadataProvider } from '@mikro-orm/decorators/legacy';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { defineConfig, PostgreSqlDriver } from '@mikro-orm/postgresql';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import KeyvRedis from '@keyv/redis';
import { CacheModule } from '@nestjs/cache-manager';
import { PassportModule } from '@nestjs/passport';
import { RedisClientOptions, RedisClusterOptions } from 'redis';
import { LoggerModule } from '../core/logging/logger.module.js';
import { InternalCommunicationApiKeyStrategy } from '../email/passport/internalcommunicationapikey.strategy.js';
import {
    KeycloakExternalDataAppConfig,
    loadKeycloakExternalDataAppConfigFiles,
    RedisConfig,
} from '../shared/config/index.js';
import { KeycloakExternalDataConfigModule } from '../shared/config/keycloak-external-data-config.module.js';
import { ErrorModule } from '../shared/error/error.module.js';
import { KeycloakExternalDataHealthModule } from './modules/health/keycloak-external-data-health.module.js';
import { KeycloakExternalDataCoreModule } from './modules/core/keycloak-external-data-core.module.js';

@Module({
    imports: [
        // EmailResolverService and RedisHealthIndicator read unnamespaced keys (e.g. EMAIL_MICROSERVICE, REDIS) from ConfigService
        ConfigModule.forRoot({ isGlobal: true, load: [loadKeycloakExternalDataAppConfigFiles] }),
        KeycloakExternalDataConfigModule,
        MikroOrmModule.forRootAsync({
            useFactory: ({ DB }: KeycloakExternalDataAppConfig) => {
                return defineConfig({
                    clientUrl: DB.CLIENT_URL,
                    user: DB.USERNAME,
                    password: DB.SECRET,
                    dbName: DB.DB_NAME,
                    forceUndefined: true,
                    entities: ['./dist/**/*.entity.js'],
                    entitiesTs: ['./src/**/*.entity.ts'],
                    metadataProvider: ReflectMetadataProvider,
                    driverOptions: {
                        ssl: DB.USE_SSL,
                    },
                });
            },
            inject: [KeycloakExternalDataAppConfig],
            driver: PostgreSqlDriver,
        }),
        PassportModule.register({ defaultStrategy: ['api-key'], property: 'passportUser' }),
        CacheModule.registerAsync({
            isGlobal: true,
            inject: [KeycloakExternalDataAppConfig],
            useFactory: (config: KeycloakExternalDataAppConfig) => {
                const redisConfig: RedisConfig = config.REDIS;
                const defaultTtlMs: number = 10_000;

                let clientOptions: RedisClientOptions | RedisClusterOptions;

                /* istanbul ignore next */
                if (redisConfig.CLUSTERED) {
                    clientOptions = {
                        defaults: {
                            username: redisConfig.USERNAME,
                            password: redisConfig.PASSWORD,
                        },
                        rootNodes: [
                            {
                                socket: {
                                    host: redisConfig.HOST,
                                    port: redisConfig.PORT,
                                    tls: redisConfig.USE_TLS,
                                    key: redisConfig.PRIVATE_KEY,
                                    cert: redisConfig.CERTIFICATE_AUTHORITIES,
                                },
                            },
                        ],
                    } satisfies RedisClusterOptions;
                } else {
                    clientOptions = {
                        username: redisConfig.USERNAME,
                        password: redisConfig.PASSWORD,
                        socket: {
                            host: redisConfig.HOST,
                            port: redisConfig.PORT,
                        },
                    } satisfies RedisClientOptions;

                    if (redisConfig.USE_TLS) {
                        clientOptions.socket = {
                            host: redisConfig.HOST,
                            port: redisConfig.PORT,
                            tls: redisConfig.USE_TLS,
                            key: redisConfig.PRIVATE_KEY,
                            cert: redisConfig.CERTIFICATE_AUTHORITIES,
                        };
                    }
                }

                const store: KeyvRedis<unknown> = new KeyvRedis(clientOptions);

                return {
                    stores: [store],
                    ttl: defaultTtlMs,
                    namespace: 'application-cache',
                };
            },
        }),
        LoggerModule.register(KeycloakExternalDataModule.name),
        ErrorModule,
        KeycloakExternalDataHealthModule,
        KeycloakExternalDataCoreModule,
    ],
    providers: [InternalCommunicationApiKeyStrategy],
})
export class KeycloakExternalDataModule {}
