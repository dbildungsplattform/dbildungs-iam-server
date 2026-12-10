import { faker } from '@faker-js/faker';
import { type CallHandler, type ExecutionContext, type INestApplication, type NestInterceptor } from '@nestjs/common';
import { type NextFunction, type Request, type Response } from 'express';
import session from 'express-session';
import {
    type BaseClient,
    type ClientMetadata,
    type Issuer,
    type IssuerMetadata,
    type UserinfoResponse as OidcUserinfoResponse,
} from 'openid-client';
import passport from 'passport';
import { type Observable } from 'rxjs';
import { UserinfoResponse } from '../../src/modules/authentication/api/userinfo.response.js';
import {
    type PermittedOrgas,
    type PersonenkontextRolleWithOrganisation,
    type PersonFields,
    PersonPermissions,
} from '../../src/modules/authentication/domain/person-permissions.js';
import { StepUpLevel } from '../../src/modules/authentication/passport/oidc.strategy.js';
import { type PassportUser } from '../../src/modules/authentication/types/user.js';
import { type OrganisationsTyp } from '../../src/modules/organisation/domain/organisation.enums.js';
import { type RollenMerkmal } from '../../src/modules/rolle/domain/rolle.enums.js';
import { RollenmerkmalSystemrechtPaar } from '../../src/modules/rolle/domain/rollenmerkmal-systemrecht-paar.js';
import { type RollenSystemRecht } from '../../src/modules/rolle/domain/systemrecht.js';
import { type IPersonPermissions } from '../../src/shared/permissions/person-permissions.interface.js';
import { type OrganisationID, type RolleID } from '../../src/shared/types/aggregate-ids.types.js';
import { createMock, type DeepMocked } from './createMock.js';

export class PersonPermissionsMock implements IPersonPermissions {
    public id: string;
    public personFields: PersonFields;

    public constructor() {
        this.id = '';
        this.personFields = {
            id: faker.string.uuid(),
            keycloakUserId: faker.string.uuid(),
            vorname: faker.person.firstName(),
            familienname: faker.person.lastName(),
            username: faker.internet.username(),
            updatedAt: faker.date.past(),
        };
    }

    public hasSystemrechteAtRootOrganisation(
        _systemrechte: RollenSystemRecht[],
        _matchAll?: boolean,
    ): Promise<boolean> {
        // eslint-disable-next-line no-restricted-syntax
        throw new Error('Method not implemented.');
    }
    public getOrgIdsWithSystemrecht(
        _systemrechte: RollenSystemRecht[],
        _withChildren: boolean,
        _matchAll?: boolean,
    ): Promise<PermittedOrgas> {
        // eslint-disable-next-line no-restricted-syntax
        throw new Error('Method not implemented.');
    }
    public getRoleIds(): Promise<RolleID[]> {
        // eslint-disable-next-line no-restricted-syntax
        throw new Error('Method not implemented.');
    }
    public getPersonenkontexteWithRolesAndOrgs(): Promise<PersonenkontextRolleWithOrganisation[]> {
        // eslint-disable-next-line no-restricted-syntax
        throw new Error('Method not implemented.');
    }
    public hasOrgVerwaltenRechtAtOrga(_typ: OrganisationsTyp, _administriertVon?: string): Promise<boolean> {
        // eslint-disable-next-line no-restricted-syntax
        throw new Error('Method not implemented.');
    }
    public hasSystemrechteAtOrganisation(): Promise<boolean> {
        return Promise.resolve(true);
    }

    public hasSystemrechtAtOrganisation(): Promise<boolean> {
        return Promise.resolve(true);
    }

    public getPermittedMerkmaleForOrga(): Promise<RollenMerkmal[]> {
        return Promise.resolve(Array.from(RollenmerkmalSystemrechtPaar.GATED_MERKMALE));
    }

    public hasPermissionForRolleMerkmale(): Promise<boolean> {
        return Promise.resolve(true);
    }

    public canModifyPerson(): Promise<boolean> {
        return Promise.resolve(true);
    }
}

export function createPersonPermissionsMock(personFields?: Partial<PersonFields>): DeepMocked<PersonPermissions> {
    const personPermissions: DeepMocked<PersonPermissions> = createMock(PersonPermissions);
    personPermissions.hasSystemrechteAtOrganisation = vi.fn().mockResolvedValue(true);
    personPermissions.hasSystemrechtAtOrganisation = vi.fn().mockResolvedValue(true);
    personPermissions.getPermittedMerkmaleForOrga = vi
        .fn()
        .mockResolvedValue(Array.from(RollenmerkmalSystemrechtPaar.GATED_MERKMALE));
    personPermissions.hasPermissionForRolleMerkmale = vi.fn(
        async (merkmale: Iterable<RollenMerkmal>, organisationId: OrganisationID): Promise<boolean> => {
            const gatedMerkmale: RollenMerkmal[] = RollenmerkmalSystemrechtPaar.gatedMerkmaleOf(merkmale);
            const permittedMerkmale: RollenMerkmal[] =
                await personPermissions.getPermittedMerkmaleForOrga(organisationId);
            return gatedMerkmale.every((merkmal: RollenMerkmal) => permittedMerkmale.includes(merkmal));
        },
    );
    personPermissions.canModifyPerson = vi.fn().mockResolvedValue(true);
    personPermissions.getPersonenkontexteWithRolesAndOrgs = vi.fn().mockResolvedValue([]);

    const personFieldsWithDefaults: PersonFields = {
        id: personFields?.id ?? faker.string.uuid(),
        keycloakUserId: personFields?.keycloakUserId ?? faker.string.uuid(),
        vorname: personFields?.vorname ?? faker.person.firstName(),
        familienname: personFields?.familienname ?? faker.person.lastName(),
        username: personFields?.username ?? faker.internet.username(),
        updatedAt: personFields?.updatedAt ?? faker.date.past(),
    };

    // define cached fields so that "isPersonPermissions" type guard works correctly in tests
    Object.defineProperty(personPermissions, 'cachedPersonenkontextsFields', []);
    Object.defineProperty(personPermissions, 'cachedRollenFields', []);
    Object.defineProperty(personPermissions, 'cachedPersonFields', personFieldsWithDefaults);

    Object.defineProperty(personPermissions, 'personFields', {
        get: vi.fn(() => personFieldsWithDefaults),
    });
    return personPermissions;
}

export function createUserinfoResponseMock(): DeepMocked<OidcUserinfoResponse> {
    return createMock(UserinfoResponse) as unknown as DeepMocked<OidcUserinfoResponse>;
}

export function createPassportUserMock(personPermissions?: PersonPermissions): PassportUser {
    return {
        userinfo: createUserinfoResponseMock(),
        personPermissions: () => Promise.resolve(personPermissions ?? createPersonPermissionsMock()),
        id_token: faker.string.uuid(),
        access_token: faker.string.uuid(),
        refresh_token: faker.string.uuid(),
        stepUpLevel: StepUpLevel.GOLD,
    };
}

export function configureSessionTestApp(
    app: INestApplication,
    sessionStore: session.MemoryStore,
    getPassportUser: () => PassportUser,
): void {
    const testPassport: passport.Authenticator = new passport.Passport();
    testPassport.serializeUser((_user: Express.User, done: (err: Error | null, id?: string) => void): void =>
        done(null, 'test-user'),
    );
    testPassport.deserializeUser((_id: string, done: (err: Error | null, user?: PassportUser) => void): void =>
        done(null, getPassportUser()),
    );

    app.use(
        session({
            secret: faker.string.alphanumeric(32),
            resave: false,
            saveUninitialized: false,
            store: sessionStore,
            cookie: {
                 secure: 'auto',
                 httpOnly: true,
                 sameSite: 'lax',
             },
        }),
    );
    app.use(testPassport.initialize({ userProperty: 'passportUser' }));
    app.use(testPassport.session());
    app.use((req: Request, res: Response, next: NextFunction): void => {
        if (req.path !== '/test/session' || req.method !== 'POST') {
            next();
            return;
        }

        const finish: () => void = (): void => {
            const csrfToken: unknown = req.query['csrfToken'];
            if (typeof csrfToken === 'string') {
                req.session.csrfToken = csrfToken;
            }
            res.sendStatus(204);
        };

        if (req.query['authenticated'] === 'false') {
            finish();
        } else {
            req.logIn(getPassportUser(), (err?: Error): void => {
                if (err) {
                    next(err);
                    return;
                }
                finish();
            });
        }
    });
}

export function clearSessionStore(sessionStore: session.MemoryStore): Promise<void> {
    return new Promise<void>((resolve: () => void, reject: (err: Error) => void): void => {
        sessionStore.clear((err?: Error): void => {
            if (err) {
                reject(err);
            } else {
                resolve();
            }
        });
    });
}

export function createOidcClientMock(clientFields?: Partial<BaseClient>): DeepMocked<BaseClient> {
    // add more properties as needed
    const client: DeepMocked<BaseClient> = {
        introspect: vi.fn().mockResolvedValue({ scope: 'openid', active: true }),
        refresh: vi.fn(),
        userinfo: vi.fn(),
        endSessionUrl: vi.fn().mockReturnValue(faker.internet.url()),
        metadata: {} as ClientMetadata,
        issuer: { metadata: {} as IssuerMetadata } as Issuer,
    } as DeepMocked<BaseClient>;
    return Object.assign(client, clientFields);
}

export function createAuthInterceptorMock(personPermissions?: PersonPermissions): NestInterceptor {
    return {
        intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
            const req: Request = context.switchToHttp().getRequest();
            req.passportUser = createPassportUserMock(personPermissions ?? createPersonPermissionsMock());
            return next.handle();
        },
    };
}
