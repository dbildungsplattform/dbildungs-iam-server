import { faker } from '@faker-js/faker';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { type NextFunction, type Request, type Response } from 'express';
import session, { type SessionData } from 'express-session';
import { type Client, type EndSessionParameters, type IssuerMetadata } from 'openid-client';
import request, { type Agent, type Response as HttpResponse } from 'supertest';
import { type App } from 'supertest/types.js';
import { type MockedObject, type MockInstance, vi } from 'vitest';
import { createMock, type DeepMocked } from '../../../../test/utils/createMock.js';

import { MikroORM } from '@mikro-orm/core';
import { type INestApplication } from '@nestjs/common';
import { clearSessionStore, configureSessionTestApp } from '../../../../test/utils/auth.mock.js';
import { CommonTestModule } from '../../../../test/utils/common-test.module.js';
import { ClassLogger } from '../../../core/logging/class-logger.js';
import { createRequestMock, createResponseMock } from '../../../../test/utils/http.mocks.js';
import {
    createOidcClientMock,
    createPassportUserMock,
    createPersonPermissionsMock,
    DatabaseTestModule,
    DoFactory,
} from '../../../../test/utils/index.js';
import { type FrontendConfig } from '../../../shared/config/frontend.config.js';
import { type KeycloakConfig } from '../../../shared/config/keycloak.config.js';
import { EmailResolverModule } from '../../email-resolver/email-resolver.module.js';
import { KeycloakUserService } from '../../keycloak-administration/index.js';
import { OrganisationRepository } from '../../organisation/persistence/organisation.repository.js';
import PersonTimeLimitService from '../../person/domain/person-time-limit-info.service.js';
import { TimeLimitOccasion } from '../../person/domain/time-limit-occasion.enums.js';
import { PersonRepository } from '../../person/persistence/person.repository.js';
import { PersonModule } from '../../person/person.module.js';
import { DBiamPersonenkontextRepo } from '../../personenkontext/persistence/dbiam-personenkontext.repo.js';
import { PersonenKontextModule } from '../../personenkontext/personenkontext.module.js';
import { RollenSystemRecht } from '../../rolle/domain/systemrecht.js';
import { RolleRepo } from '../../rolle/repo/rolle.repo.js';
import { RolleModule } from '../../rolle/rolle.module.js';
import { ServiceProviderModule } from '../../service-provider/service-provider.module.js';
import { PersonPermissionsRepo } from '../domain/person-permission.repo.js';
import { type PersonenkontextRolleWithOrganisation, type PersonPermissions } from '../domain/person-permissions.js';
import { CsrfTokenService } from '../services/csrf-token.service.js';
import { OIDC_CLIENT } from '../services/oidc-client.service.js';
import { type PassportUser } from '../types/user.js';
import { AuthenticationController } from './authentication.controller.js';
import type { CsrfTokenResponse } from './csrf-token.response.js';
import { LoginGuard } from './login.guard.js';
import { UserinfoResponse } from './userinfo.response.js';

async function createSession(
    httpServer: App,
    sessionStore: session.MemoryStore,
    isAuthenticated: boolean,
    csrfToken?: string,
): Promise<Agent> {
    const agent: Agent = request.agent(httpServer);
    await agent.post('/test/session').query({ authenticated: isAuthenticated, csrfToken }).expect(204);
    vi.mocked(sessionStore.destroy).mockClear();
    return agent;
}

function countSessions(sessionStore: session.MemoryStore): Promise<number | undefined> {
    return new Promise((resolve: (count?: number) => void, reject: (err: Error) => void): void => {
        sessionStore.length((err?: Error, count?: number): void => {
            if (err) {
                reject(err);
            } else {
                resolve(count);
            }
        });
    });
}

describe('AuthenticationController', () => {
    let module: TestingModule;
    let app: INestApplication;
    let httpServer: App;
    let authController: AuthenticationController;
    let oidcClient: DeepMocked<Client>;
    let frontendConfig: FrontendConfig;
    const keycloakUserServiceMock: DeepMocked<KeycloakUserService> = createMock(KeycloakUserService);
    let keyCloakConfig: KeycloakConfig;
    const personTimeLimitServiceMock: DeepMocked<PersonTimeLimitService> = createMock(PersonTimeLimitService);
    let csrfTokenService: CsrfTokenService;
    const logger: DeepMocked<ClassLogger> = createMock(ClassLogger);
    let passportUser: PassportUser;
    let logoutRequest: Request | undefined;
    let logoutResponse: Response | undefined;
    const sessionStore: session.MemoryStore = new session.MemoryStore();
    const destroySession: session.MemoryStore['destroy'] = sessionStore.destroy.bind(sessionStore);

    beforeAll(async () => {
        module = await Test.createTestingModule({
            controllers: [AuthenticationController],
            imports: [
                CommonTestModule,
                ServiceProviderModule,
                DatabaseTestModule.forRoot({ isDatabaseRequired: true }),
                PersonModule,
                PersonenKontextModule,
                RolleModule,
                EmailResolverModule,
            ],
            providers: [
                CsrfTokenService,
                {
                    provide: PersonPermissionsRepo,
                    useValue: createMock(PersonPermissionsRepo),
                },
                {
                    provide: OrganisationRepository,
                    useValue: createMock(OrganisationRepository),
                },
                {
                    provide: RolleRepo,
                    useValue: createMock(RolleRepo),
                },
                {
                    provide: OIDC_CLIENT,
                    useValue: createOidcClientMock(),
                },
                {
                    provide: KeycloakUserService,
                    useValue: keycloakUserServiceMock,
                },
                {
                    provide: PersonTimeLimitService,
                    useValue: personTimeLimitServiceMock,
                },
            ],
        })
            .overrideProvider(PersonRepository)
            .useValue(createMock(PersonRepository))
            .overrideProvider(DBiamPersonenkontextRepo)
            .useValue(createMock(DBiamPersonenkontextRepo))
            .overrideProvider(ClassLogger)
            .useValue(logger)
            .overrideGuard(LoginGuard)
            .useValue({ canActivate: (): boolean => true })
            .compile();

        await DatabaseTestModule.setupDatabase(module.get(MikroORM));

        authController = module.get(AuthenticationController);
        oidcClient = module.get(OIDC_CLIENT);
        frontendConfig = module.get(ConfigService).getOrThrow<FrontendConfig>('FRONTEND');
        keyCloakConfig = module.get(ConfigService).getOrThrow<KeycloakConfig>('KEYCLOAK');
        csrfTokenService = module.get(CsrfTokenService);

        app = module.createNestApplication();
        configureSessionTestApp(app, sessionStore, (): PassportUser => passportUser);
        app.use((req: Request, res: Response, next: NextFunction): void => {
            if (req.path === '/auth/logout') {
                logoutRequest = req;
                logoutResponse = res;
                vi.spyOn(req, 'logout');
                vi.spyOn(res, 'redirect');
            }
            next();
        });
        await app.init();
        httpServer = app.getHttpServer() as App;
    });

    beforeEach(async () => {
        passportUser = createPassportUserMock();
        logoutRequest = undefined;
        logoutResponse = undefined;
        oidcClient.issuer.metadata = {} as IssuerMetadata;
        vi.spyOn(sessionStore, 'destroy');
        await clearSessionStore(sessionStore);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.resetAllMocks();
    });

    afterAll(async () => {
        const orm: MikroORM = module.get(MikroORM);

        await orm.close(true);
        await app.close();
    });

    it('should be defined', () => {
        expect(authController).toBeDefined();
    });

    describe('Login', () => {
        it('should redirect', () => {
            const responseMock: Response = createResponseMock();
            const session: SessionData = { cookie: { originalMaxAge: 0 } };

            authController.login(responseMock, session);

            expect(responseMock.redirect).toHaveBeenCalledWith(frontendConfig.DEFAULT_LOGIN_REDIRECT);
        });

        it('should redirect to saved redirectUrl', () => {
            const responseMock: Response = createResponseMock();
            const user: { redirect_uri: string } = { redirect_uri: faker.internet.url() };
            const passport: { user: { redirect_uri: string } } = { user: user };
            const sessionMock: SessionData = {
                redirectUrl: passport.user.redirect_uri,
                passport: passport,
                cookie: { originalMaxAge: 0 },
            };

            authController.login(responseMock, sessionMock);

            expect(responseMock.redirect).toHaveBeenCalledWith(sessionMock.redirectUrl);
        });
    });

    describe('POST /auth/logout', () => {
        const sessionToken: string = 'session-token';

        it('should log out and destroy the stored session', async () => {
            const agent: Agent = await createSession(httpServer, sessionStore, true, sessionToken);
            expect(await countSessions(sessionStore)).toBe(1);

            await agent.post('/auth/logout').set('x-csrf-token', sessionToken).expect(302);

            expect(logoutRequest?.logout).toHaveBeenCalledOnce();
            // Passport regenerates the session; the controller then destroys the new session.
            expect(sessionStore.destroy).toHaveBeenCalledTimes(2);
            expect(await countSessions(sessionStore)).toBe(0);
            await agent.get('/auth/csrf-token').expect(401);
        });

        it.each([
            { isAuthenticated: true, csrfToken: undefined },
            { isAuthenticated: true, csrfToken: 'wrong-token' },
            { isAuthenticated: true, csrfToken: ['session-token'] },
            { isAuthenticated: true, csrfToken: { token: 'session-token' } },
            { isAuthenticated: false, csrfToken: undefined },
            { isAuthenticated: false, csrfToken: 'wrong-token' },
        ])(
            'should reject invalid token $csrfToken for authenticated=$isAuthenticated without changing the session',
            async ({ isAuthenticated, csrfToken }: { isAuthenticated: boolean; csrfToken: unknown }): Promise<void> => {
                const agent: Agent = await createSession(httpServer, sessionStore, isAuthenticated, sessionToken);

                await agent.post('/auth/logout').send({ csrfToken }).expect(400);

                expect(logoutRequest?.logout).not.toHaveBeenCalled();
                expect(sessionStore.destroy).not.toHaveBeenCalled();
                expect(logoutResponse?.redirect).not.toHaveBeenCalled();
                expect(oidcClient.endSessionUrl).not.toHaveBeenCalled();
                expect(await countSessions(sessionStore)).toBe(1);
                if (isAuthenticated) {
                    await agent.get('/auth/csrf-token').expect(200).expect({ csrfToken: sessionToken });
                }
            },
        );

        it.each([{ authorization: 'Bearer some-token' }, { 'api-key': 'some-key' }])(
            'should not exempt an authenticated session because of headers %j',
            async (headers: Request['headers']): Promise<void> => {
                const agent: Agent = await createSession(httpServer, sessionStore, true, sessionToken);

                await agent.post('/auth/logout').set(headers).expect(400);

                expect(logoutRequest?.logout).not.toHaveBeenCalled();
                expect(sessionStore.destroy).not.toHaveBeenCalled();
                expect(logoutResponse?.redirect).not.toHaveBeenCalled();
            },
        );

        it.each(['', 'wrong-token'])(
            'should reject an invalid CSRF header token %j without changing the session',
            async (csrfToken: string): Promise<void> => {
                const agent: Agent = await createSession(httpServer, sessionStore, true, sessionToken);

                await agent.post('/auth/logout').set('x-csrf-token', csrfToken).expect(400);

                expect(logoutRequest?.logout).not.toHaveBeenCalled();
                expect(sessionStore.destroy).not.toHaveBeenCalled();
                expect(logoutResponse?.redirect).not.toHaveBeenCalled();
                await agent.get('/auth/csrf-token').expect(200).expect({ csrfToken: sessionToken });
            },
        );

        it('should reject an authenticated logout if no session token has been issued', async () => {
            const agent: Agent = await createSession(httpServer, sessionStore, true);

            await agent.post('/auth/logout').send({ csrfToken: sessionToken }).expect(400);

            expect(logoutRequest?.logout).not.toHaveBeenCalled();
            expect(sessionStore.destroy).not.toHaveBeenCalled();
            expect(logoutResponse?.redirect).not.toHaveBeenCalled();
        });

        it.each([
            { isAuthenticated: true, source: 'header' },
            { isAuthenticated: true, source: 'form' },
            { isAuthenticated: false, source: 'header' },
            { isAuthenticated: false, source: 'form' },
        ])(
            'should allow a valid $source token for authenticated=$isAuthenticated',
            async ({ isAuthenticated, source }: { isAuthenticated: boolean; source: string }): Promise<void> => {
                const agent: Agent = await createSession(httpServer, sessionStore, isAuthenticated, sessionToken);
                const logout: request.Test = agent.post('/auth/logout');
                if (source === 'header') {
                    logout.set('x-csrf-token', sessionToken);
                } else {
                    logout.type('form').send({ csrfToken: sessionToken });
                }

                await logout.expect(302).expect('Location', frontendConfig.LOGOUT_REDIRECT);

                expect(logoutRequest?.logout).toHaveBeenCalledOnce();
                expect(await countSessions(sessionStore)).toBe(0);
            },
        );

        it('should allow an unknown unauthenticated user without a CSRF token', async () => {
            await request(httpServer)
                .post('/auth/logout')
                .expect(302)
                .expect('Location', frontendConfig.LOGOUT_REDIRECT);

            expect(logoutRequest?.logout).toHaveBeenCalledOnce();
            expect(await countSessions(sessionStore)).toBe(0);
        });

        describe('when end_session_endpoint is defined', () => {
            it('should preserve the ID token when Passport logout clears the user', async () => {
                const agent: Agent = await createSession(httpServer, sessionStore, true, sessionToken);
                oidcClient.issuer.metadata = { end_session_endpoint: faker.internet.url() } as IssuerMetadata;
                const endSessionUrl: string = faker.internet.url();
                oidcClient.endSessionUrl.mockReturnValueOnce(endSessionUrl);

                await agent
                    .post('/auth/logout')
                    .set('x-csrf-token', sessionToken)
                    .expect(302)
                    .expect('Location', endSessionUrl);

                expect(logoutRequest?.passportUser).toBeNull();
                expect(oidcClient.endSessionUrl).toHaveBeenCalledWith<[EndSessionParameters]>({
                    id_token_hint: passportUser.id_token,
                    post_logout_redirect_uri: frontendConfig.LOGOUT_REDIRECT,
                    client_id: oidcClient.metadata.client_id,
                });
            });

            it('should support logout without an ID token', async () => {
                oidcClient.issuer.metadata = { end_session_endpoint: faker.internet.url() } as IssuerMetadata;
                const endSessionUrl: string = faker.internet.url();
                oidcClient.endSessionUrl.mockReturnValueOnce(endSessionUrl);

                await request(httpServer).post('/auth/logout').expect(302).expect('Location', endSessionUrl);

                expect(oidcClient.endSessionUrl).toHaveBeenCalledWith<[EndSessionParameters]>({
                    id_token_hint: undefined,
                    post_logout_redirect_uri: frontendConfig.LOGOUT_REDIRECT,
                    client_id: oidcClient.metadata.client_id,
                });
            });
        });

        describe('when end_session_endpoint is not defined', () => {
            it('should redirect to the configured frontend URL', async () => {
                const agent: Agent = await createSession(httpServer, sessionStore, true, sessionToken);

                await agent
                    .post('/auth/logout')
                    .set('x-csrf-token', sessionToken)
                    .expect(302)
                    .expect('Location', frontendConfig.LOGOUT_REDIRECT);
                expect(oidcClient.endSessionUrl).not.toHaveBeenCalled();
            });
        });

        describe('when request.logout fails', () => {
            it('should log the error, destroy the session and redirect', async () => {
                const agent: Agent = await createSession(httpServer, sessionStore, true, sessionToken);
                const logoutError: Error = new Error('Session save failed');
                vi.spyOn(sessionStore, 'set').mockImplementationOnce(
                    (_id: string, _session: SessionData, callback?: (err?: Error) => void): void => {
                        callback?.(logoutError);
                    },
                );

                await agent
                    .post('/auth/logout')
                    .set('x-csrf-token', sessionToken)
                    .expect(302)
                    .expect('Location', frontendConfig.LOGOUT_REDIRECT);

                expect(logger.logUnknownAsError).toHaveBeenCalledWith(expect.any(String), logoutError);
                expect(sessionStore.destroy).toHaveBeenCalled();
                expect(await countSessions(sessionStore)).toBe(0);
            });
        });

        describe('when session.destroy fails', () => {
            it('should log the error and still redirect', async () => {
                const agent: Agent = await createSession(httpServer, sessionStore, true, sessionToken);
                const destroyError: Error = new Error('Session destruction failed');
                vi.mocked(sessionStore.destroy)
                    .mockImplementationOnce(destroySession)
                    .mockImplementationOnce((_id: string, callback?: (err?: Error) => void): void => {
                        callback?.(destroyError);
                    });

                await agent
                    .post('/auth/logout')
                    .set('x-csrf-token', sessionToken)
                    .expect(302)
                    .expect('Location', frontendConfig.LOGOUT_REDIRECT);

                expect(logger.logUnknownAsError).toHaveBeenCalledWith(expect.any(String), destroyError);
            });
        });

        it('should still redirect when both logout and session destruction fail', async () => {
            const agent: Agent = await createSession(httpServer, sessionStore, true, sessionToken);
            const logoutError: Error = new Error('Session save failed');
            const destroyError: Error = new Error('Session destruction failed');
            vi.spyOn(sessionStore, 'set').mockImplementationOnce(
                (_id: string, _session: SessionData, callback?: (err?: Error) => void): void => {
                    callback?.(logoutError);
                },
            );
            vi.mocked(sessionStore.destroy).mockImplementationOnce(
                (_id: string, callback?: (err?: Error) => void): void => {
                    callback?.(destroyError);
                },
            );

            await agent
                .post('/auth/logout')
                .set('x-csrf-token', sessionToken)
                .expect(302)
                .expect('Location', frontendConfig.LOGOUT_REDIRECT);

            expect(logger.logUnknownAsError).toHaveBeenCalledWith(expect.any(String), logoutError);
            expect(logger.logUnknownAsError).toHaveBeenCalledWith(expect.any(String), destroyError);
        });

        it('should wait for session destruction before redirecting', async () => {
            const agent: Agent = await createSession(httpServer, sessionStore, true, sessionToken);
            let finishDestroy: () => void = (): never => {
                throw new Error('Session destruction has not started');
            };
            const destructionStarted: Promise<void> = new Promise((resolve: () => void): void => {
                vi.mocked(sessionStore.destroy)
                    .mockImplementationOnce(destroySession)
                    .mockImplementationOnce((id: string, callback?: (err?: Error) => void): void => {
                        finishDestroy = (): void => destroySession(id, callback);
                        resolve();
                    });
            });
            const response: Promise<HttpResponse> = agent
                .post('/auth/logout')
                .set('x-csrf-token', sessionToken)
                .expect(302)
                .expect('Location', frontendConfig.LOGOUT_REDIRECT)
                .then((result: HttpResponse): HttpResponse => result);

            await destructionStarted;
            try {
                expect(logoutResponse?.redirect).not.toHaveBeenCalled();
            } finally {
                finishDestroy();
            }
            await response;
            expect(await countSessions(sessionStore)).toBe(0);
        });
    });

    describe('info', () => {
        function setupRequest(passportUser?: PassportUser): Request {
            const requestMock: MockedObject<Request> = createRequestMock({
                passportUser,
            });
            return requestMock;
        }

        it('should return user info', async () => {
            const permissions: DeepMocked<PersonPermissions> = createPersonPermissionsMock({
                updatedAt: new Date(Date.now()),
            });
            permissions.getRoleIds.mockResolvedValue([]);
            permissions.getPersonenkontexteWithRolesAndOrgs.mockImplementation(
                (): Promise<PersonenkontextRolleWithOrganisation[]> =>
                    Promise.resolve([
                        {
                            organisation: DoFactory.createOrganisation(true),
                            rolle: { systemrechte: [RollenSystemRecht.PERSONEN_VERWALTEN], serviceProviderIds: [] },
                        },
                    ]),
            );

            const passwordUpdatedAt: Date = faker.date.past();
            keycloakUserServiceMock.getLastPasswordChange.mockResolvedValueOnce({
                ok: true,
                value: passwordUpdatedAt,
            });

            const deadline: Date = faker.date.future();
            personTimeLimitServiceMock.getPersonTimeLimitInfo.mockResolvedValueOnce([
                {
                    occasion: TimeLimitOccasion.KOPERS,
                    deadline,
                },
            ]);

            const requestMock: Request = setupRequest();
            const result: UserinfoResponse = await authController.info(permissions, requestMock);

            expect(result).toBeInstanceOf(UserinfoResponse);
            expect(result).toMatchObject({
                sub: permissions.personFields.keycloakUserId,
                personId: permissions.personFields.id,
                given_name: permissions.personFields.vorname,
                family_name: permissions.personFields.familienname,
                preferred_username: permissions.personFields.username,
                password_updated_at: passwordUpdatedAt.toISOString(),
                timeLimits: [{ occasion: TimeLimitOccasion.KOPERS, deadline: deadline.toISOString() }],
            });
            expect(result.personenkontexte).toHaveLength(1);
        });
    });

    describe('ResetPassword', () => {
        it('should redirect to the correct Keycloak URL', () => {
            const responseMock: Response = createResponseMock();
            const redirectUrl: string = faker.internet.url();
            const loginHint: string = faker.internet.username();
            authController.resetPassword(redirectUrl, loginHint, responseMock);
            const keyCloakRealm: string = keyCloakConfig.REALM_NAME.toLowerCase();
            const expectedUrl: string = `${oidcClient.issuer.metadata.authorization_endpoint}?client_id=${keyCloakRealm}&login_hint=${loginHint}&response_type=code&scope=openid&kc_action=UPDATE_PASSWORD&redirect_uri=${redirectUrl}`;
            expect(responseMock.redirect).toHaveBeenCalledWith(expectedUrl);
        });
    });

    describe('GET /auth/logout/csrf-token', () => {
        it('should explicitly allow an unauthenticated session without a token to log out', async () => {
            const agent: Agent = await createSession(httpServer, sessionStore, false);

            await agent.get('/auth/logout/csrf-token').expect(204).expect('Cache-Control', 'no-store');

            await agent.post('/auth/logout').expect(302).expect('Location', frontendConfig.LOGOUT_REDIRECT);
            expect(await countSessions(sessionStore)).toBe(0);
        });

        it('should return the retained token needed to log out after authentication expires', async () => {
            const csrfToken: string = faker.string.alphanumeric(64);
            const agent: Agent = await createSession(httpServer, sessionStore, false, csrfToken);

            await agent.get('/auth/csrf-token').expect(401);
            await agent
                .get('/auth/logout/csrf-token')
                .expect(200)
                .expect('Cache-Control', 'no-store')
                .expect({ csrfToken });

            await agent.post('/auth/logout').type('form').send({ csrfToken }).expect(302);
            expect(await countSessions(sessionStore)).toBe(0);
        });

        it('should issue the token needed by an authenticated session that does not have one yet', async () => {
            const agent: Agent = await createSession(httpServer, sessionStore, true);

            const response: HttpResponse = await agent.get('/auth/logout/csrf-token').expect(200);
            const { csrfToken }: CsrfTokenResponse = response.body as CsrfTokenResponse;
            expect(csrfToken).toMatch(/^[a-f0-9]{64}$/);

            await agent.post('/auth/logout').type('form').send({ csrfToken }).expect(302);
        });
    });

    describe('GET /auth/csrf-token', () => {
        it.each([undefined, 'existing-token'])(
            'should reject an unauthenticated session with token %s',
            async (csrfToken: string | undefined): Promise<void> => {
                const agent: Agent = await createSession(httpServer, sessionStore, false, csrfToken);
                const generateToken: MockInstance<CsrfTokenService['generateToken']> = vi.spyOn(
                    csrfTokenService,
                    'generateToken',
                );

                await agent.get('/auth/csrf-token').expect(401);

                expect(generateToken).not.toHaveBeenCalled();
            },
        );

        it('should return the existing session token without generating another', async () => {
            const existingToken: string = faker.string.alphanumeric(64);
            const agent: Agent = await createSession(httpServer, sessionStore, true, existingToken);
            const generateToken: MockInstance<CsrfTokenService['generateToken']> = vi.spyOn(
                csrfTokenService,
                'generateToken',
            );

            await agent.get('/auth/csrf-token').expect(200).expect({ csrfToken: existingToken });

            expect(generateToken).not.toHaveBeenCalled();
        });

        it('should persist a generated token, reuse it and accept it for logout', async () => {
            const agent: Agent = await createSession(httpServer, sessionStore, true);

            const response: HttpResponse = await agent.get('/auth/csrf-token').expect(200);
            const body: CsrfTokenResponse = response.body as CsrfTokenResponse;
            expect(body.csrfToken).toMatch(/^[a-f0-9]{64}$/);
            expect(response.body).toEqual({ csrfToken: body.csrfToken });

            await agent.get('/auth/csrf-token').expect(200).expect({ csrfToken: body.csrfToken });
            await agent
                .post('/auth/logout')
                .set('x-csrf-token', body.csrfToken)
                .expect(302)
                .expect('Location', frontendConfig.LOGOUT_REDIRECT);
            expect(await countSessions(sessionStore)).toBe(0);
            await agent.get('/auth/csrf-token').expect(401);
        });

        it('should reject a token issued to another session', async () => {
            const firstAgent: Agent = await createSession(httpServer, sessionStore, true);
            const secondAgent: Agent = await createSession(httpServer, sessionStore, true);
            const response: HttpResponse = await firstAgent.get('/auth/csrf-token').expect(200);
            const body: CsrfTokenResponse = response.body as CsrfTokenResponse;
            await secondAgent.get('/auth/csrf-token').expect(200);

            await secondAgent.post('/auth/logout').set('x-csrf-token', body.csrfToken).expect(400);

            expect(logoutRequest?.logout).not.toHaveBeenCalled();
            expect(sessionStore.destroy).not.toHaveBeenCalled();
            expect(await countSessions(sessionStore)).toBe(2);
        });

        it('should return 500 and log a token-generation error', async () => {
            const agent: Agent = await createSession(httpServer, sessionStore, true);
            const generationError: Error = new Error('Generation failed');
            vi.spyOn(csrfTokenService, 'generateToken').mockImplementationOnce((): never => {
                throw generationError;
            });

            await agent.get('/auth/csrf-token').expect(500);

            expect(logger.error).toHaveBeenCalledWith('Failed to generate CSRF token', generationError);
        });
    });
});
