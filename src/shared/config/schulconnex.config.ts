import { IsInt, IsOptional, IsPositive, Min, ValidateBy, isObject } from 'class-validator';

export const PUSH_OIDC_CLIENT_SECRET_REF_PATTERN: RegExp = /^[A-Z0-9_]+$/;

export class SchulconnexConfig {
    @Min(0)
    @IsInt()
    public readonly LIMIT_PERSONENINFO!: number;

    @IsInt()
    @IsPositive()
    public readonly PUSH_MAX_ATTEMPTS!: number;

    @IsInt()
    @IsPositive()
    public readonly PUSH_RETRY_DELAY_MS!: number;

    @IsInt()
    @IsPositive()
    public readonly PUSH_REQUEST_TIMEOUT_MS!: number;

    /**
     * Number of persons loaded and published per batch when a Rollenerweiterung event is split into person events.
     */
    @IsInt()
    @IsPositive()
    public readonly PUSH_ROLLENERWEITERUNG_FAN_OUT_BATCH_SIZE!: number;

    @IsOptional()
    @ValidateBy({
        name: 'isOidcClientSecretMap',
        validator: {
            validate: (value: unknown) =>
                isObject(value) &&
                Object.entries(value).every(
                    ([ref, secret]: [string, unknown]) =>
                        PUSH_OIDC_CLIENT_SECRET_REF_PATTERN.test(ref) &&
                        typeof secret === 'string' &&
                        secret.trim().length > 0,
                ),
            defaultMessage: () =>
                'PUSH_OIDC_CLIENT_SECRETS must be an object with [A-Z0-9_]+ keys and nonblank string values',
        },
    })
    public readonly PUSH_OIDC_CLIENT_SECRETS?: Readonly<Record<string, string>>;
}
