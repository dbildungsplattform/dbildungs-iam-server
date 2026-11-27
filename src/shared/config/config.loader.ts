import { plainToInstance } from 'class-transformer';
import { validateSync, type ValidationError } from 'class-validator';
import fs from 'fs';
import { merge, mergeWith } from 'lodash-es';
import EnvConfig from './config.env.js';
import { EmailAppConfig } from './email-app.config.js';
import { getEmailConfig } from './email-config.env.js';
import { ConfigLoaderValidationError } from './errors/config-loader-validation.error.js';
import { JsonConfig } from './json.config.js';
import { getKeycloakExternalDataAppConfig } from './keycloak-external-data-config.env.js';
import { KeycloakExternalDataAppConfig } from './keycloak-external-data-app.config.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseFileToJSON(path: string): any {
    const file: string = fs.readFileSync(path, { encoding: 'utf8' });
    return JSON.parse(file);
}

function replaceSentinelNodes(_target: unknown, source: unknown, key: string): unknown {
    return key === 'SENTINEL_NODES' ? source : undefined;
}

export function loadConfigFiles(): JsonConfig {
    const secretFilePath: string = './config/secrets.json';

    // eslint-disable-next-line @typescript-eslint/no-explicit-any,@typescript-eslint/no-unsafe-assignment
    const json: any = parseFileToJSON('./config/config.json');
    let secrets: unknown;
    if (fs.existsSync(secretFilePath)) {
        secrets = parseFileToJSON(secretFilePath);
    } else {
        secrets = null;
    }
    // Environmental override
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const env: any = EnvConfig();

    let merged: unknown;
    if (secrets != null) {
        merged = mergeWith(json, secrets, env, replaceSentinelNodes);
    } else {
        merged = mergeWith(json, env, replaceSentinelNodes);
    }

    const mergedConfig: JsonConfig = plainToInstance(JsonConfig, merged, {
        enableImplicitConversion: false,
        exposeDefaultValues: true,
    });
    const errors: ValidationError[] = validateSync(mergedConfig, {
        skipMissingProperties: false,
        whitelist: true,
        forbidUnknownValues: true,
    });
    if (errors.length !== 0) {
        throw new ConfigLoaderValidationError(errors);
    }
    return mergedConfig;
}

export function loadEmailAppConfigFiles(): EmailAppConfig {
    const secretFilePath: string = './config/email-secrets.json';

    // eslint-disable-next-line @typescript-eslint/no-explicit-any,@typescript-eslint/no-unsafe-assignment
    const json: any = parseFileToJSON('./config/email-config.json');
    let secrets: unknown;
    if (fs.existsSync(secretFilePath)) {
        secrets = parseFileToJSON(secretFilePath);
    } else {
        secrets = null;
    }
    // Environmental override
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const env: any = getEmailConfig();
    let merged: unknown;
    if (secrets != null) {
        merged = merge(json, secrets, env);
    } else {
        merged = merge(json, env);
    }

    const mergedConfig: EmailAppConfig = plainToInstance(EmailAppConfig, merged, {
        enableImplicitConversion: false,
        exposeDefaultValues: true,
    });

    const errors: ValidationError[] = validateSync(mergedConfig, {
        skipMissingProperties: false,
        whitelist: true,
        forbidUnknownValues: true,
    });
    if (errors.length !== 0) {
        throw new ConfigLoaderValidationError(errors);
    }
    return mergedConfig;
}

export function loadKeycloakExternalDataAppConfigFiles(): KeycloakExternalDataAppConfig {
    const secretFilePath: string = './config/keycloak-external-data-secrets.json';

    // eslint-disable-next-line @typescript-eslint/no-explicit-any,@typescript-eslint/no-unsafe-assignment
    const json: any = parseFileToJSON('./config/keycloak-external-data-config.json');
    let secrets: unknown;
    if (fs.existsSync(secretFilePath)) {
        secrets = parseFileToJSON(secretFilePath);
    } else {
        secrets = null;
    }
    // Environmental override
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const env: any = getKeycloakExternalDataAppConfig();
    let merged: unknown;
    if (secrets != null) {
        merged = merge(json, secrets, env);
    } else {
        merged = merge(json, env);
    }

    const mergedConfig: KeycloakExternalDataAppConfig = plainToInstance(KeycloakExternalDataAppConfig, merged, {
        enableImplicitConversion: false,
        exposeDefaultValues: true,
    });

    const errors: ValidationError[] = validateSync(mergedConfig, {
        skipMissingProperties: false,
        whitelist: true,
        forbidUnknownValues: true,
    });
    if (errors.length !== 0) {
        throw new ConfigLoaderValidationError(errors);
    }
    return mergedConfig;
}
