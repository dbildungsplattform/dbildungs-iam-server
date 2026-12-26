import fs from 'fs';
import { type PathLike } from 'node:fs';
import 'reflect-metadata'; // some decorators use reflect-metadata in the background
import { type Mock } from 'vitest';
import { type DeepPartial } from '../../../test/utils/index.js';
import { RollenArt } from '../../modules/rolle/domain/rolle.enums.js';
import { EmailAppConfig } from './email-app.config.js';
import {
    JsonConfig,
    KeycloakExternalDataAppConfig,
    loadConfigFiles,
    loadEmailAppConfigFiles,
    loadKeycloakExternalDataAppConfigFiles,
} from './index.js';

describe('configloader', () => {
    describe('loadConfigFiles', () => {
        beforeEach(() => {
            vi.stubEnv('SCHULCONNEX_PUSH_OIDC_SECRETS_DIR', undefined);
            for (const key of Object.keys(process.env)) {
                if (key.startsWith('SCHULCONNEX_PUSH_OIDC_SECRET_')) {
                    vi.stubEnv(key, undefined);
                }
            }
        });

        afterEach(() => {
            vi.unstubAllEnvs();
        });

        describe('when the base config is valid', () => {
            let readFileSyncSpy: Mock;

            const config: DeepPartial<JsonConfig> = {
                HOST: {
                    PORT: 8080,
                },
                FRONTEND: {
                    PORT: 8081,
                    TRUST_PROXY: false,
                    BACKEND_ADDRESS: 'http://localhost:8080',
                    SECURE_COOKIE: false,
                    SESSION_SECRET: 'SessionSecretForDevelopment',
                    SESSION_TTL_MS: 1000,
                    OIDC_CALLBACK_URL: 'http://localhost:9091/api/frontend/login',
                    DEFAULT_LOGIN_REDIRECT: '/login?done',
                    LOGOUT_REDIRECT: '/logout',
                    ERROR_PAGE_REDIRECT: '/error',
                    STATUS_REDIRECT_URL: '/',
                },
                FEATUREFLAG: {
                    FEATURE_FLAG_ROLLE_BEARBEITEN: true,
                    FEATURE_FLAG_BEFRISTUNG_BEARBEITEN: true,
                    FEATURE_FLAG_ROLLE_ERWEITERN: true,
                    FEATURE_FLAG_SET_UEM_PASSWORD: true,
                    FEATURE_FLAG_SCHULISCHE_ANGEBOTE_ERSTELLEN: true,
                },
                DB: {
                    CLIENT_URL: 'postgres://localhost:5432',
                    USERNAME: 'admin',
                    DB_NAME: 'test-db',
                    USE_SSL: false,
                },
                KEYCLOAK: {
                    BASE_URL: 'localhost:8080',
                    EXTERNAL_BASE_URL: 'localhost:8080',
                    ADMIN_CLIENT_ID: 'admin-cli',
                    ADMIN_REALM_NAME: 'master',
                    REALM_NAME: 'schulportal',
                    CLIENT_ID: 'schulportal',
                    TEST_CLIENT_ID: 'schulportal-test',
                    SERVICE_CLIENT_ID: 'spsh-service',
                },
                REDIS: {
                    HOST: 'localhost',
                    PORT: 6379,
                    USERNAME: 'default',
                    USE_TLS: false,
                },
                LOGGING: {
                    DEFAULT_LOG_LEVEL: 'debug',
                },
                LDAP: {
                    URL: 'ldap://localhost',
                    BIND_DN: 'cn=admin,dc=schule-sh,dc=de',
                    BASE_DN: 'dc=schule-sh,dc=de',
                    RETRY_WRAPPER_NUMBER_OF_RETRIES: 3,
                    RETRY_WRAPPER_DELAY_IN_MS: 15000,
                },
                ITSLEARNING: {
                    ENABLED: true,
                    ENDPOINT: 'http://itslearning',
                    USERNAME: 'username',
                    ROOT: 'sh',
                    ROOT_OEFFENTLICH: 'oeffentlich',
                    ROOT_ERSATZ: 'ersatz',
                    MAX_ATTEMPTS: 5,
                    MAX_BATCH_SIZE: 100,
                    RETRY_DELAY_MS: 15000,
                },
                PRIVACYIDEA: {
                    ENDPOINT: 'http://localhost:5000',
                    USERNAME: 'admin',
                    PASSWORD: 'admin',
                    USER_RESOLVER: 'mariadb_resolver',
                    REALM: 'defrealm',
                },
                VIDIS: {
                    BASE_URL: 'dummy-url',
                    CLIENT_ID: 'dummy-username',
                    KEYCLOAK_CLIENT_ID: 'vidis-test',
                    CLIENT_SECRET: 'dummy-password',
                    SYNC_SCHOOLS_PAGE_SIZE: 5,
                    REGION: 'Schleswig-Holstein',
                },
                OX: {
                    ENABLED: true,
                    ENDPOINT: 'https://ox_ip:ox_port/webservices/OXUserService',
                    CONTEXT_ID: '1337',
                    CONTEXT_NAME: 'context1',
                    USERNAME: 'username',
                    USER_PASSWORD_DEFAULT: 'password',
                    EMAIL_ADDRESS_DELETED_EVENT_DELAY: 0,
                },
                EMAIL: {
                    NON_ENABLED_EMAIL_ADDRESSES_DEADLINE_IN_DAYS: 180,
                },
                IMPORT: {
                    CSV_FILE_MAX_SIZE_IN_MB: 10,
                    CSV_MAX_NUMBER_OF_USERS: 2001,
                    PASSPHRASE_SECRET: '44abDqJk2qgwRbpGfO0VZx7DpXeFsm7R',
                    PASSPHRASE_SALT: 'YDp6fYkbUcj4ZkyAOnbAHGQ9O72htc5M',
                },
                SYSTEM: {
                    RENAME_WAITING_TIME_IN_SECONDS: 2,
                    STEP_UP_TIMEOUT_ENABLED: 'true',
                    STEP_UP_TIMEOUT_IN_SECONDS: 10,
                },
                HEADER_API_KEY: {
                    INTERNAL_COMMUNICATION_API_KEY: 'test123',
                },
                KAFKA: {
                    BROKER: 'localhost:9094',
                    TOPIC_PREFIX: 'local.',
                    USER_TOPIC: 'spsh-user-topic',
                    USER_DLQ_TOPIC: 'spsh-user-dlq-topic',
                    GROUP_ID: 'nestjs-kafka',
                    SESSION_TIMEOUT: 300000,
                    HEARTBEAT_INTERVAL: 10000,
                    ENABLED: true,
                    SSL_ENABLED: true,
                    SSL_CA_PATH: '/tls/ca.pem',
                    SSL_CERT_PATH: '/tls/client-cert.pem',
                    SSL_KEY_PATH: '/tls/client-key.pem',
                },
                PORTAL: {
                    ROLLENART_ALLOWLIST_FUER_SYSTEMRECHT_EINGESCHRAENKT_NEUE_BENUTZER_ERSTELLEN: [
                        RollenArt.LERN,
                        RollenArt.EXTERN,
                    ],
                },
                CRON: {
                    PERSON_WITHOUT_ORG_LIMIT: 30,
                    EMAIL_ADDRESSES_DELETE_LIMIT: 10,
                },
                EMAIL_MICROSERVICE: {
                    ENDPOINT: 'http://localhost:9091/',
                },
                SCHULCONNEX: {
                    LIMIT_PERSONENINFO: 2500,
                    PUSH_MAX_ATTEMPTS: 5,
                    PUSH_RETRY_DELAY_MS: 15000,
                    PUSH_REQUEST_TIMEOUT_MS: 30000,
                },
            };

            const secrets: DeepPartial<JsonConfig> = {
                DB: { SECRET: 'SuperSecretSecret' },
                KEYCLOAK: {
                    ADMIN_SECRET: 'AdminClientSecret',
                    CLIENT_SECRET: 'ClientSecret',
                    SERVICE_CLIENT_PRIVATE_JWKS: '{"keys":[]}',
                },
                LDAP: { ADMIN_PASSWORD: 'password' },
                FRONTEND: { SESSION_SECRET: 'SessionSecret' },
                FEATUREFLAG: {},
                REDIS: { PASSWORD: 'password' },
                ITSLEARNING: {
                    PASSWORD: 'password',
                },
                OX: {
                    PASSWORD: 'password',
                },
                SCHULCONNEX: {
                    PUSH_OIDC_CLIENT_SECRETS: { EXAMPLE_PROVIDER: 'local-example', LOCAL_PROVIDER: 'local-only' },
                },
            };

            beforeEach(() => {
                vi.spyOn(fs, 'existsSync').mockReturnValue(true);
                readFileSyncSpy = vi.spyOn(fs, 'readFileSync').mockReturnValueOnce(JSON.stringify(config));
            });

            afterEach(() => {
                vi.clearAllMocks();
                vi.unstubAllEnvs();
            });

            it('should return validated JsonConfig', () => {
                readFileSyncSpy.mockReturnValueOnce(JSON.stringify(secrets));

                const validatedConfig: JsonConfig = loadConfigFiles();

                expect(validatedConfig).toBeInstanceOf(JsonConfig);
                expect(readFileSyncSpy).toHaveBeenCalledTimes(2);
                expect(validatedConfig.SCHULCONNEX.PUSH_OIDC_CLIENT_SECRETS).toEqual(
                    secrets.SCHULCONNEX?.PUSH_OIDC_CLIENT_SECRETS,
                );
            });

            it('should override individual push OIDC secrets from the environment and preserve other entries', () => {
                readFileSyncSpy.mockReturnValueOnce(JSON.stringify(secrets));
                vi.stubEnv('SCHULCONNEX_PUSH_OIDC_SECRET_EXAMPLE_PROVIDER', 'env-override');
                vi.stubEnv('SCHULCONNEX_PUSH_OIDC_SECRET_ENV_PROVIDER', 'env-only');

                const validatedConfig: JsonConfig = loadConfigFiles();

                expect(validatedConfig.SCHULCONNEX.PUSH_OIDC_CLIENT_SECRETS).toEqual({
                    EXAMPLE_PROVIDER: 'env-override',
                    LOCAL_PROVIDER: 'local-only',
                    ENV_PROVIDER: 'env-only',
                });
            });

            it('should load only push OIDC keys from the shared secret using the full suffix as the reference', () => {
                const secretsDir: string = '/run/secrets/dbildungs-iam-server';
                vi.stubEnv('SCHULCONNEX_PUSH_OIDC_SECRETS_DIR', secretsDir);
                const readdirSyncSpy: Mock = vi.spyOn(fs, 'readdirSync');
                readdirSyncSpy.mockReturnValue([
                    'db-password',
                    'push_oidc_client_secrets_EXAMPLE_PROVIDER',
                    'push_oidc_client_secrets_OTHER',
                ]);
                readFileSyncSpy
                    .mockReturnValueOnce(JSON.stringify(secrets))
                    .mockReturnValueOnce('shared-example')
                    .mockReturnValueOnce('shared-other');

                const validatedConfig: JsonConfig = loadConfigFiles();

                expect(readFileSyncSpy).toHaveBeenCalledTimes(4);
                expect(readFileSyncSpy).toHaveBeenCalledWith(
                    `${secretsDir}/push_oidc_client_secrets_EXAMPLE_PROVIDER`,
                    'utf8',
                );
                expect(readFileSyncSpy).toHaveBeenCalledWith(`${secretsDir}/push_oidc_client_secrets_OTHER`, 'utf8');
                expect(validatedConfig.SCHULCONNEX.PUSH_OIDC_CLIENT_SECRETS).toEqual({
                    EXAMPLE_PROVIDER: 'shared-example',
                    LOCAL_PROVIDER: 'local-only',
                    OTHER: 'shared-other',
                });
            });

            it.each([
                ['a non-object', 'not-an-object'],
                ['an invalid reference', { 'not-uppercase': 'invalid-key' }],
                ['a non-string secret', { EXAMPLE_PROVIDER: 123 }],
                ['a blank secret', { EXAMPLE_PROVIDER: ' \t ' }],
            ])('should reject a push OIDC secret map with %s', (_description: string, secretMap: unknown) => {
                readFileSyncSpy.mockReturnValueOnce(
                    JSON.stringify({ ...secrets, SCHULCONNEX: { PUSH_OIDC_CLIENT_SECRETS: secretMap } }),
                );

                expect(() => loadConfigFiles()).toThrow(
                    'property SCHULCONNEX.PUSH_OIDC_CLIENT_SECRETS has failed the following constraints: isOidcClientSecretMap',
                );
            });

            it('should replace the complete Sentinel endpoint list with an environment override', () => {
                const sentinelConfig: DeepPartial<JsonConfig> = {
                    ...config,
                    REDIS: {
                        ...config.REDIS,
                        SENTINEL_ENABLED: true,
                        SENTINEL_MASTER_NAME: 'test-master',
                        SENTINEL_USE_TLS: false,
                        SENTINEL_NODES: [
                            { HOST: 'old-sentinel-1.example', PORT: 26379 },
                            { HOST: 'old-sentinel-2.example', PORT: 26379 },
                        ],
                    },
                };
                readFileSyncSpy
                    .mockReset()
                    .mockReturnValueOnce(JSON.stringify(sentinelConfig))
                    .mockReturnValueOnce(JSON.stringify(secrets));
                vi.spyOn(fs, 'existsSync').mockReturnValue(true);
                vi.stubEnv('REDIS_SENTINEL_NODES', '[{"HOST":"new-sentinel.example","PORT":26379}]');

                const validatedConfig: JsonConfig = loadConfigFiles();

                expect(validatedConfig.REDIS.SENTINEL_NODES).toEqual([{ HOST: 'new-sentinel.example', PORT: 26379 }]);
            });

            it('should preserve Sentinel endpoints when no environment override is provided', () => {
                const sentinelConfig: DeepPartial<JsonConfig> = {
                    ...config,
                    REDIS: {
                        ...config.REDIS,
                        SENTINEL_ENABLED: true,
                        SENTINEL_MASTER_NAME: 'test-master',
                        SENTINEL_USE_TLS: false,
                        SENTINEL_NODES: [{ HOST: 'sentinel.example', PORT: 26379 }],
                    },
                };
                readFileSyncSpy
                    .mockReset()
                    .mockReturnValueOnce(JSON.stringify(sentinelConfig))
                    .mockReturnValueOnce(JSON.stringify(secrets));
                vi.spyOn(fs, 'existsSync').mockReturnValue(true);

                const validatedConfig: JsonConfig = loadConfigFiles();

                expect(validatedConfig.REDIS.SENTINEL_NODES).toEqual([{ HOST: 'sentinel.example', PORT: 26379 }]);
            });

            it('should reject missing Sentinel TLS despite configured Redis data-node settings', () => {
                const sentinelConfig: DeepPartial<JsonConfig> = {
                    ...config,
                    REDIS: {
                        ...config.REDIS,
                        SENTINEL_MASTER_NAME: 'test-master',
                        SENTINEL_NODES: [{ HOST: 'sentinel.example', PORT: 26379 }],
                        SENTINEL_USE_TLS: undefined,
                    },
                };
                readFileSyncSpy
                    .mockReset()
                    .mockReturnValueOnce(JSON.stringify(sentinelConfig))
                    .mockReturnValueOnce(JSON.stringify(secrets));
                vi.spyOn(fs, 'existsSync').mockReturnValue(true);
                vi.stubEnv('REDIS_SENTINEL_ENABLED', 'true');
                vi.stubEnv('REDIS_SENTINEL_USE_TLS', undefined);

                expect(() => loadConfigFiles()).toThrow('SENTINEL_USE_TLS');
            });
        });

        describe('When there is no secrets config', () => {
            beforeAll(() => {
                vi.clearAllMocks();
            });

            const config: DeepPartial<JsonConfig> = {
                HOST: {
                    PORT: 8080,
                },
                FRONTEND: {
                    PORT: 8081,
                    TRUST_PROXY: false,
                    BACKEND_ADDRESS: 'http://localhost:8080',
                    SECURE_COOKIE: false,
                    SESSION_SECRET: 'SessionSecretForDevelopment',
                    SESSION_TTL_MS: 1000,
                    OIDC_CALLBACK_URL: 'http://localhost:9091/api/frontend/login',
                    DEFAULT_LOGIN_REDIRECT: '/login?done',
                    LOGOUT_REDIRECT: '/logout',
                    ERROR_PAGE_REDIRECT: '/error',
                    STATUS_REDIRECT_URL: '/',
                },
                FEATUREFLAG: {
                    FEATURE_FLAG_ROLLE_BEARBEITEN: true,
                    FEATURE_FLAG_BEFRISTUNG_BEARBEITEN: true,
                    FEATURE_FLAG_ROLLE_ERWEITERN: true,
                    FEATURE_FLAG_SET_UEM_PASSWORD: true,
                    FEATURE_FLAG_SCHULISCHE_ANGEBOTE_ERSTELLEN: true,
                },
                DB: {
                    CLIENT_URL: 'postgres://localhost:5432',
                    USERNAME: 'admin',
                    DB_NAME: 'test-db',
                    USE_SSL: false,
                    SECRET: 'gehaim',
                },
                KEYCLOAK: {
                    BASE_URL: 'localhost:8080',
                    EXTERNAL_BASE_URL: 'localhost:8080',
                    ADMIN_CLIENT_ID: 'admin-cli',
                    ADMIN_REALM_NAME: 'master',
                    REALM_NAME: 'schulportal',
                    CLIENT_ID: 'schulportal',
                    ADMIN_SECRET: 'geheimer Admin',
                    CLIENT_SECRET: 'geheimer client',
                    TEST_CLIENT_ID: 'schulportal-test',
                    SERVICE_CLIENT_ID: 'spsh-service',
                    SERVICE_CLIENT_PRIVATE_JWKS: '{"keys":[]}',
                },
                REDIS: {
                    HOST: 'localhost',
                    PORT: 6379,
                    USERNAME: 'default',
                    USE_TLS: false,
                    PASSWORD: 'topsecret',
                },
                LOGGING: {
                    DEFAULT_LOG_LEVEL: 'debug',
                },
                LDAP: {
                    URL: 'ldap://localhost',
                    BIND_DN: 'cn=admin,dc=schule-sh,dc=de',
                    ADMIN_PASSWORD: 'password',
                    BASE_DN: 'dc=schule-sh,dc=de',
                    RETRY_WRAPPER_NUMBER_OF_RETRIES: 3,
                    RETRY_WRAPPER_DELAY_IN_MS: 15000,
                },
                ITSLEARNING: {
                    ENABLED: true,
                    ENDPOINT: 'http://itslearning',
                    USERNAME: 'username',
                    PASSWORD: 'password',
                    ROOT: 'sh',
                    ROOT_OEFFENTLICH: 'oeffentlich',
                    ROOT_ERSATZ: 'ersatz',
                    MAX_ATTEMPTS: 5,
                    MAX_BATCH_SIZE: 100,
                    RETRY_DELAY_MS: 15000,
                },
                PRIVACYIDEA: {
                    ENDPOINT: 'http://localhost:5000',
                    USERNAME: 'admin',
                    PASSWORD: 'admin',
                    USER_RESOLVER: 'mariadb_resolver',
                    REALM: 'defrealm',
                },
                VIDIS: {
                    BASE_URL: 'dummy-url',
                    CLIENT_ID: 'dummy-username',
                    KEYCLOAK_CLIENT_ID: 'vidis-test',
                    CLIENT_SECRET: 'dummy-password',
                    SYNC_SCHOOLS_PAGE_SIZE: 5,
                    REGION: 'Schleswig-Holstein',
                },
                OX: {
                    ENABLED: true,
                    ENDPOINT: 'https://ox_ip:ox_port/webservices/OXUserService',
                    CONTEXT_ID: '1337',
                    CONTEXT_NAME: 'context1',
                    USERNAME: 'username',
                    PASSWORD: 'password',
                    USER_PASSWORD_DEFAULT: 'password',
                    EMAIL_ADDRESS_DELETED_EVENT_DELAY: 0,
                },
                EMAIL: {
                    NON_ENABLED_EMAIL_ADDRESSES_DEADLINE_IN_DAYS: 180,
                },
                IMPORT: {
                    CSV_FILE_MAX_SIZE_IN_MB: 10,
                    CSV_MAX_NUMBER_OF_USERS: 2001,
                    PASSPHRASE_SECRET: '44abDqJk2qgwRbpGfO0VZx7DpXeFsm7R',
                    PASSPHRASE_SALT: 'YDp6fYkbUcj4ZkyAOnbAHGQ9O72htc5M',
                },
                SYSTEM: {
                    RENAME_WAITING_TIME_IN_SECONDS: 2,
                    STEP_UP_TIMEOUT_ENABLED: 'true',
                    STEP_UP_TIMEOUT_IN_SECONDS: 10,
                },
                HEADER_API_KEY: {
                    INTERNAL_COMMUNICATION_API_KEY: 'test123',
                },
                KAFKA: {
                    BROKER: 'localhost',
                    TOPIC_PREFIX: 'local.',
                    USER_TOPIC: 'spsh-user-topic',
                    USER_DLQ_TOPIC: 'spsh-user-dlq-topic',
                    GROUP_ID: 'nestjs-kafka',
                    SESSION_TIMEOUT: 300000,
                    HEARTBEAT_INTERVAL: 10000,
                    ENABLED: true,
                    SSL_ENABLED: false,
                    SSL_CA_PATH: undefined,
                    SSL_CERT_PATH: undefined,
                    SSL_KEY_PATH: undefined,
                },
                PORTAL: {
                    ROLLENART_ALLOWLIST_FUER_SYSTEMRECHT_EINGESCHRAENKT_NEUE_BENUTZER_ERSTELLEN: [
                        RollenArt.LERN,
                        RollenArt.EXTERN,
                    ],
                },
                CRON: {
                    PERSON_WITHOUT_ORG_LIMIT: 30,
                    EMAIL_ADDRESSES_DELETE_LIMIT: 10,
                },
                EMAIL_MICROSERVICE: {
                    ENDPOINT: 'http://localhost:9091/',
                },
                SCHULCONNEX: {
                    LIMIT_PERSONENINFO: 2500,
                    PUSH_MAX_ATTEMPTS: 5,
                    PUSH_RETRY_DELAY_MS: 15000,
                    PUSH_REQUEST_TIMEOUT_MS: 30000,
                },
            };

            it("should not load the secrets file if it can't find it", () => {
                const existsSyncSpy: Mock = vi.spyOn(fs, 'existsSync').mockImplementation((name: PathLike): boolean => {
                    if (name === './config/secrets.json') {
                        return false;
                    }
                    throw new Error(`Unknown file ${name.toString()}`);
                });
                vi.spyOn(fs, 'readFileSync').mockReturnValueOnce(JSON.stringify(config));
                const validatedConfig: JsonConfig = loadConfigFiles();
                expect(existsSyncSpy).toHaveBeenCalledTimes(1);
                expect(validatedConfig.SCHULCONNEX.PUSH_OIDC_CLIENT_SECRETS).toBeUndefined();
            });
        });

        describe('when config is invalid', () => {
            let readFileSyncSpy: Mock;

            const config: DeepPartial<JsonConfig> = {
                HOST: {
                    PORT: 1,
                },
                FRONTEND: {
                    PORT: 2,
                },
                DB: {
                    CLIENT_URL: '',
                    DB_NAME: '',
                },
                KEYCLOAK: {
                    BASE_URL: '',
                    ADMIN_CLIENT_ID: '',
                    ADMIN_REALM_NAME: '',
                    REALM_NAME: '',
                    CLIENT_ID: '',
                    TEST_CLIENT_ID: '',
                },
            };

            beforeEach(() => {
                readFileSyncSpy = vi.spyOn(fs, 'readFileSync').mockReturnValue(JSON.stringify(config));
            });

            afterEach(() => {
                vi.clearAllMocks();
            });

            it('should throw', () => {
                expect(() => loadConfigFiles()).toThrow();
                expect(readFileSyncSpy).toHaveBeenCalled();
            });
        });
    });

    describe('loadEmailAppConfigFiles', () => {
        describe('when config is valid', () => {
            let readFileSyncSpy: Mock;

            const config: DeepPartial<EmailAppConfig> = {
                HOST: {
                    PORT: 8080,
                },
                LOGGING: {
                    DEFAULT_LOG_LEVEL: 'debug',
                },
                DB: {
                    CLIENT_URL: 'postgres://localhost:5432',
                    USERNAME: 'admin',
                    DB_NAME: 'test-db',
                    USE_SSL: false,
                },
                OX: {
                    ENABLED: true,
                    ENDPOINT: 'https://ox_ip:ox_port/webservices/OXUserService',
                    CONTEXT_ID: '1337',
                    CONTEXT_NAME: 'context1',
                    USERNAME: 'username',
                    USER_PASSWORD_DEFAULT: 'password',
                    EMAIL_ADDRESS_DELETED_EVENT_DELAY: 0,
                },
                LDAP: {
                    ENABLED: true,
                    URL: 'ldap://localhost',
                    BIND_DN: 'cn=admin,dc=schule-sh,dc=de',
                    BASE_DN: 'dc=schule-sh,dc=de',
                    RETRY_WRAPPER_NUMBER_OF_RETRIES: 3,
                    RETRY_WRAPPER_DELAY_IN_MS: 15000,
                },
                LDAP_UNDI: {
                    ENABLED: true,
                    URL: 'ldap://localhost',
                    BIND_DN: 'cn=admin,dc=schule-sh,dc=de',
                    BASE_DN: 'dc=schule-sh,dc=de',
                    RETRY_WRAPPER_NUMBER_OF_RETRIES: 3,
                    RETRY_WRAPPER_DELAY_IN_MS: 15000,
                },
                EMAIL: {
                    NON_ENABLED_EMAIL_ADDRESSES_DEADLINE_IN_DAYS: 90,
                },
                HEADER_API_KEY: {
                    INTERNAL_COMMUNICATION_API_KEY: 'test123',
                },
            };

            const secrets: DeepPartial<EmailAppConfig> = {
                DB: { SECRET: 'SuperSecretSecret' },
                LDAP: { ADMIN_PASSWORD: 'password' },
                LDAP_UNDI: { ADMIN_PASSWORD: 'password' },
                OX: {
                    PASSWORD: 'password',
                },
            };

            beforeEach(() => {
                readFileSyncSpy = vi.spyOn(fs, 'readFileSync').mockReturnValueOnce(JSON.stringify(config));
                readFileSyncSpy = vi.spyOn(fs, 'readFileSync').mockReturnValueOnce(JSON.stringify(secrets));
            });

            afterEach(() => {
                vi.clearAllMocks();
            });

            it('should return validated JsonConfig', () => {
                vi.spyOn(fs, 'existsSync').mockReturnValueOnce(true);
                const validatedConfig: EmailAppConfig = loadEmailAppConfigFiles();
                expect(validatedConfig).toBeInstanceOf(EmailAppConfig);
                expect(readFileSyncSpy).toHaveBeenCalledTimes(2);
            });
        });

        describe('When there is no secrets config', () => {
            beforeAll(() => {
                vi.clearAllMocks();
            });

            const config: DeepPartial<EmailAppConfig> = {
                HOST: {
                    PORT: 8080,
                },
                LOGGING: {
                    DEFAULT_LOG_LEVEL: 'debug',
                },
                DB: {
                    CLIENT_URL: 'postgres://localhost:5432',
                    USERNAME: 'admin',
                    DB_NAME: 'test-db',
                    USE_SSL: false,
                    SECRET: 'x',
                },
                OX: {
                    ENABLED: true,
                    ENDPOINT: 'https://ox_ip:ox_port/webservices/OXUserService',
                    CONTEXT_ID: '1337',
                    CONTEXT_NAME: 'context1',
                    USERNAME: 'username',
                    USER_PASSWORD_DEFAULT: 'password',
                    EMAIL_ADDRESS_DELETED_EVENT_DELAY: 0,
                    PASSWORD: 'x',
                },
                LDAP: {
                    ENABLED: true,
                    URL: 'ldap://localhost',
                    BIND_DN: 'cn=admin,dc=schule-sh,dc=de',
                    BASE_DN: 'dc=schule-sh,dc=de',
                    ADMIN_PASSWORD: 'x',
                    RETRY_WRAPPER_NUMBER_OF_RETRIES: 3,
                    RETRY_WRAPPER_DELAY_IN_MS: 15000,
                },
                LDAP_UNDI: {
                    ENABLED: true,
                    URL: 'ldap://localhost',
                    BIND_DN: 'cn=admin,dc=schule-sh,dc=de',
                    BASE_DN: 'dc=schule-sh,dc=de',
                    ADMIN_PASSWORD: 'x',
                    RETRY_WRAPPER_NUMBER_OF_RETRIES: 3,
                    RETRY_WRAPPER_DELAY_IN_MS: 15000,
                },
                EMAIL: {
                    NON_ENABLED_EMAIL_ADDRESSES_DEADLINE_IN_DAYS: 90,
                },
                HEADER_API_KEY: {
                    INTERNAL_COMMUNICATION_API_KEY: 'test123',
                },
            };

            it("should not load the secrets file if it can't find it", () => {
                const existsSyncSpy: Mock = vi.spyOn(fs, 'existsSync').mockImplementation((name: PathLike): boolean => {
                    if (name === './config/email-secrets.json') {
                        return false;
                    }
                    throw new Error(`Unknown file ${name.toString()}`);
                });
                vi.spyOn(fs, 'readFileSync').mockReturnValueOnce(JSON.stringify(config));
                loadEmailAppConfigFiles();
                expect(existsSyncSpy).toHaveBeenCalledTimes(1);
            });
        });

        describe('when config is invalid', () => {
            let readFileSyncSpy: Mock;

            const config: DeepPartial<EmailAppConfig> = {
                HOST: {
                    PORT: 1,
                },
            };

            beforeEach(() => {
                readFileSyncSpy = vi.spyOn(fs, 'readFileSync').mockReturnValue(JSON.stringify(config));
            });

            afterEach(() => {
                vi.clearAllMocks();
            });

            it('should throw', () => {
                expect(() => loadEmailAppConfigFiles()).toThrow();
                expect(readFileSyncSpy).toHaveBeenCalled();
            });
        });
    });

    describe('loadKeycloakExternalDataAppConfigFiles', () => {
        describe('when config is valid', () => {
            let readFileSyncSpy: Mock;

            const config: DeepPartial<KeycloakExternalDataAppConfig> = {
                HOST: {
                    PORT: 8080,
                },
                LOGGING: {
                    DEFAULT_LOG_LEVEL: 'debug',
                },
                DB: {
                    CLIENT_URL: 'postgres://localhost:5432',
                    USERNAME: 'admin',
                    DB_NAME: 'test-db',
                    USE_SSL: false,
                },
                REDIS: {
                    HOST: 'localhost',
                    PORT: 6379,
                    USERNAME: 'default',
                    USE_TLS: false,
                },
                HEADER_API_KEY: {
                    INTERNAL_COMMUNICATION_API_KEY: 'test123',
                },
                EMAIL_MICROSERVICE: {
                    ENDPOINT: 'http://localhost:9091/',
                },
            };

            const secrets: DeepPartial<KeycloakExternalDataAppConfig> = {
                DB: { SECRET: 'SuperSecretSecret' },
                REDIS: { PASSWORD: 'password' },
            };

            beforeEach(() => {
                readFileSyncSpy = vi.spyOn(fs, 'readFileSync').mockReturnValueOnce(JSON.stringify(config));
                readFileSyncSpy = vi.spyOn(fs, 'readFileSync').mockReturnValueOnce(JSON.stringify(secrets));
            });

            afterEach(() => {
                vi.clearAllMocks();
            });

            it('should return validated JsonConfig', () => {
                vi.spyOn(fs, 'existsSync').mockReturnValueOnce(true);
                const validatedConfig: KeycloakExternalDataAppConfig = loadKeycloakExternalDataAppConfigFiles();
                expect(validatedConfig).toBeInstanceOf(KeycloakExternalDataAppConfig);
                expect(readFileSyncSpy).toHaveBeenCalledTimes(2);
            });
        });
        describe('when config is invalid', () => {
            let readFileSyncSpy: Mock;
            const config: DeepPartial<KeycloakExternalDataAppConfig> = {
                HOST: {
                    PORT: 1,
                },
                LOGGING: {
                    DEFAULT_LOG_LEVEL: '',
                },
                DB: {
                    CLIENT_URL: '',
                    USERNAME: '',
                    DB_NAME: '',
                    USE_SSL: false,
                },
                REDIS: {
                    HOST: '',
                    PORT: 1,
                    USERNAME: '',
                    USE_TLS: false,
                },
                HEADER_API_KEY: {
                    INTERNAL_COMMUNICATION_API_KEY: '',
                },
                EMAIL_MICROSERVICE: {
                    ENDPOINT: '',
                },
            };

            const secrets: DeepPartial<KeycloakExternalDataAppConfig> = {
                DB: { SECRET: 'SuperSecretSecret' },
                REDIS: { PASSWORD: 'password' },
            };

            beforeEach(() => {
                readFileSyncSpy = vi.spyOn(fs, 'readFileSync').mockReturnValueOnce(JSON.stringify(config));
                readFileSyncSpy = vi.spyOn(fs, 'readFileSync').mockReturnValueOnce(JSON.stringify(secrets));
            });

            afterEach(() => {
                vi.clearAllMocks();
            });

            it('should throw an error for invalid config', () => {
                expect(() => loadKeycloakExternalDataAppConfigFiles()).toThrow();
                expect(readFileSyncSpy).toHaveBeenCalled();
            });
        });

        describe('when there is no secrets config', () => {
            const config: DeepPartial<KeycloakExternalDataAppConfig> = {
                HOST: {
                    PORT: 8080,
                },
                LOGGING: {
                    DEFAULT_LOG_LEVEL: 'debug',
                },
                DB: {
                    CLIENT_URL: 'postgres://localhost:5432',
                    USERNAME: 'admin',
                    DB_NAME: 'test-db',
                    USE_SSL: false,
                },
                REDIS: {
                    HOST: 'localhost',
                    PORT: 6379,
                    USERNAME: 'default',
                    USE_TLS: false,
                },
                HEADER_API_KEY: {
                    INTERNAL_COMMUNICATION_API_KEY: 'test123',
                },
                EMAIL_MICROSERVICE: {
                    ENDPOINT: 'http://localhost:9091/',
                },
            };

            beforeAll(() => {
                vi.clearAllMocks();
            });

            afterEach(() => {
                vi.clearAllMocks();
            });

            it("should not load the secrets file if it can't find it", () => {
                const existsSyncSpy: Mock = vi.spyOn(fs, 'existsSync').mockImplementation((name: PathLike): boolean => {
                    if (name === './config/keycloak-external-data-secrets.json') {
                        return false;
                    }
                    throw new Error(`Unknown file ${name.toString()}`);
                });
                vi.spyOn(fs, 'readFileSync').mockReturnValueOnce(JSON.stringify(config));
                expect(() => loadKeycloakExternalDataAppConfigFiles()).toThrow();
                expect(existsSyncSpy).toHaveBeenCalledTimes(1);
            });
        });
    });
});
