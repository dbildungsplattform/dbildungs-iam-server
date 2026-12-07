import { HttpModule, HttpService } from '@nestjs/axios';
import { type ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { AxiosError, type AxiosResponse } from 'axios';
import { finalize, of, Subject, throwError } from 'rxjs';
import { createServer, type AddressInfo, type Server as NetServer, type Socket } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { ConfigTestModule, LoggingTestModule } from '../../../../../../test/utils/index.js';
import { Ok } from '../../../../../shared/util/result.js';
import { ClassLogger } from '../../../../../core/logging/class-logger.js';
import { type ServerConfig } from '../../../../../shared/config/index.js';
import { type SchulconnexConfig } from '../../../../../shared/config/schulconnex.config.js';
import { SchulconnexPushError } from '../../../../../shared/error/index.js';
import { PersonenInfoKontextOrganisationDtoV2 } from '../../../api/personinfo/v2/person-info-kontext-organisation.response.v2.js';
import { PersonInfoKontextDtoV2 } from '../../../api/personinfo/v2/person-info-kontext.response.v2.js';
import { PersonInfoPersonDtoV2 } from '../../../api/personinfo/v2/person-info-person.response.v2.js';
import {
    SchulconnexErreichbarkeitTyp,
    SchulconnexOrganisationTyp,
    SchulconnexPersonenstatus,
    SchulconnexRolle,
} from '../../../api/schulconnex-enums.js';
import { SchulconnexPushRegistry } from '../../domain/schulconnex-push-registry.js';
import {
    SchulconnexPushApiTestServer,
    type RecordedPushApiRequest,
} from '../../testing/schulconnex-push-api-test-server.js';
import { SchulconnexPushApiClient } from './schulconnex-push-api.client.js';

function createRegistry(baseUrl: string): SchulconnexPushRegistry<true> {
    return SchulconnexPushRegistry.construct('registry-1', new Date(), new Date(), 'service-provider-1', baseUrl, 10);
}

function createKontext(overrides: Partial<PersonInfoKontextDtoV2> = {}): PersonInfoKontextDtoV2 {
    return new PersonInfoKontextDtoV2({
        id: 'kontext-1',
        organisation: PersonenInfoKontextOrganisationDtoV2.createNew({
            id: 'schule-1',
            kennung: '123456',
            name: 'Testschule',
            typ: SchulconnexOrganisationTyp.SCHULE,
        }),
        rolle: SchulconnexRolle.LEHR,
        spshRolleId: 'rolle-1',
        erreichbarkeiten: [{ typ: SchulconnexErreichbarkeitTyp.EMAIL, kennung: 'anna@example.org' }],
        personenstatus: SchulconnexPersonenstatus.AKTIV,
        gruppen: [],
        ...overrides,
    });
}

function createAxiosError(status: number): AxiosError {
    return new AxiosError('request failed', AxiosError.ERR_BAD_RESPONSE, undefined, undefined, {
        status,
    } as AxiosResponse);
}

function expectPushError(result: Result<void, unknown>): void {
    expect(result.ok).toBe(false);
    expect(result.ok ? undefined : result.error).toBeInstanceOf(SchulconnexPushError);
}

describe('SchulconnexPushApiClient', () => {
    let module: TestingModule;
    let sut: SchulconnexPushApiClient;
    let httpService: HttpService;
    let loggerMock: ClassLogger;
    let server: SchulconnexPushApiTestServer;
    let registry: SchulconnexPushRegistry<true>;

    beforeAll(async () => {
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        server = new SchulconnexPushApiTestServer();
        await server.start();
        registry = createRegistry(server.url);

        module = await Test.createTestingModule({
            imports: [LoggingTestModule, ConfigTestModule, HttpModule],
            providers: [SchulconnexPushApiClient],
        }).compile();

        sut = module.get(SchulconnexPushApiClient);
        httpService = module.get(HttpService);
        loggerMock = module.get(ClassLogger);
    });

    afterAll(async () => {
        await module.close();
        await server.stop();
        vi.restoreAllMocks();
    });

    beforeEach(() => {
        server.clearRequests();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
    });

    function singleRequest(): RecordedPushApiRequest {
        const requests: RecordedPushApiRequest[] = server.getRequests();
        expect(requests).toHaveLength(1);

        return requests[0] as RecordedPushApiRequest;
    }

    describe('upsertPerson', () => {
        it('should PUT the person with the person id as referrer', async () => {
            const result: Result<void, unknown> = await sut.upsertPerson(
                registry,
                'person-1',
                new PersonInfoPersonDtoV2({ familienname: 'Test', vorname: 'Anna', familiennamen: 'Test' }),
            );

            expect(result.ok).toBe(true);
            const request: RecordedPushApiRequest = singleRequest();
            expect(request.method).toBe('PUT');
            expect(request.path).toBe('/v1/personen/person-1');
            expect(request.body).toEqual({
                referrer: 'person-1',
                name: { familienname: 'Test', vorname: 'Anna' },
            });
        });

        it('should ignore trailing slashes of the registry base url', async () => {
            const result: Result<void, unknown> = await sut.upsertPerson(
                createRegistry(`${server.url}/`),
                'person-1',
                new PersonInfoPersonDtoV2({ familienname: 'Test', vorname: 'Anna', familiennamen: 'Test' }),
            );

            expect(result.ok).toBe(true);
            expect(singleRequest().path).toBe('/v1/personen/person-1');
        });

        it('should encode the person id in the path', async () => {
            await sut.upsertPerson(
                registry,
                'a/b c',
                new PersonInfoPersonDtoV2({ familienname: 'Test', vorname: 'Anna', familiennamen: 'Test' }),
            );

            expect(singleRequest().path).toBe('/v1/personen/a%2Fb%20c');
        });
    });

    describe('deletePerson', () => {
        it('should send a DELETE with an empty payload', async () => {
            const result: Result<void, unknown> = await sut.deletePerson(registry, 'person-1');

            expect(result.ok).toBe(true);
            const request: RecordedPushApiRequest = singleRequest();
            expect(request.method).toBe('DELETE');
            expect(request.path).toBe('/v1/personen/person-1');
            expect(request.body).toEqual({});
            expect(request.headers['content-type']).toContain('application/json');
        });
    });

    describe('upsertPersonenkontext', () => {
        it('should PUT the personenkontext with the kontext id as referrer', async () => {
            const result: Result<void, unknown> = await sut.upsertPersonenkontext(
                registry,
                'person-1',
                createKontext(),
            );

            expect(result.ok).toBe(true);
            const request: RecordedPushApiRequest = singleRequest();
            expect(request.method).toBe('PUT');
            expect(request.path).toBe('/v1/personen/person-1/personenkontexte/kontext-1');
            expect(request.body).toEqual({
                referrer: 'kontext-1',
                rolle: 'Lehr',
                spshRolleId: 'rolle-1',
                erreichbarkeiten: [{ typ: 'E-Mail', kennung: 'anna@example.org' }],
                personenstatus: 'Aktiv',
                organisation: { id: 'schule-1', kennung: '123456', name: 'Testschule' },
            });
        });

        it('should send a null personenstatus if there is none', async () => {
            await sut.upsertPersonenkontext(registry, 'person-1', createKontext({ personenstatus: undefined }));

            expect((singleRequest().body as { personenstatus: unknown }).personenstatus).toBeNull();
        });

        it.each([
            ['kennung', { kennung: undefined }],
            ['name', { name: undefined }],
        ])(
            'should return an error without sending if the organisation has no %s',
            async (_field: string, orgaOverride: { kennung?: undefined; name?: undefined }) => {
                const result: Result<void, unknown> = await sut.upsertPersonenkontext(
                    registry,
                    'person-1',
                    createKontext({
                        organisation: PersonenInfoKontextOrganisationDtoV2.createNew({
                            id: 'schule-1',
                            kennung: '123456',
                            name: 'Testschule',
                            ...orgaOverride,
                        }),
                    }),
                );

                expectPushError(result);
                expect(server.getRequests()).toHaveLength(0);
            },
        );
    });

    describe('deletePersonenkontext', () => {
        it('should send a DELETE for the personenkontext', async () => {
            const result: Result<void, unknown> = await sut.deletePersonenkontext(registry, 'person-1', 'kontext-1');

            expect(result.ok).toBe(true);
            const request: RecordedPushApiRequest = singleRequest();
            expect(request.method).toBe('DELETE');
            expect(request.path).toBe('/v1/personen/person-1/personenkontexte/kontext-1');
        });
    });

    describe('error handling', () => {
        it('should return an error after all attempts if the target is unreachable', async () => {
            const requestSpy: MockInstance = vi.spyOn(httpService, 'request');
            const unreachable: SchulconnexPushRegistry<true> = createRegistry('http://127.0.0.1:1');
            const warnSpy: MockInstance = vi.spyOn(loggerMock, 'logUnknownAsWarning');
            const errorSpy: MockInstance = vi.spyOn(loggerMock, 'logUnknownAsError');

            const result: Result<void, unknown> = await sut.deletePerson(unreachable, 'person-1');

            expectPushError(result);
            expect(requestSpy).toHaveBeenCalledTimes(3);
            expect(warnSpy).toHaveBeenCalledTimes(2);
            expect(errorSpy).toHaveBeenCalledTimes(1);
        });

        it('should time out and retry if the target accepts the connection but never responds', async () => {
            const sockets: Socket[] = [];
            const silentServer: NetServer = createServer((socket: Socket) => {
                sockets.push(socket);
            });
            await new Promise<void>((resolve: () => void) => {
                silentServer.listen(0, '127.0.0.1', resolve);
            });
            const { port }: AddressInfo = silentServer.address() as AddressInfo;
            const requestSpy: MockInstance = vi.spyOn(httpService, 'request');

            try {
                const result: Result<void, unknown> = await sut.deletePerson(
                    createRegistry(`http://127.0.0.1:${port}`),
                    'person-1',
                );

                expectPushError(result);
                expect(requestSpy).toHaveBeenCalledTimes(3);
                expect(requestSpy).toHaveBeenCalledWith(expect.objectContaining({ timeout: 200 }));
            } finally {
                sockets.forEach((socket: Socket) => socket.destroy());
                await new Promise<void>((resolve: () => void) => {
                    silentServer.close(() => resolve());
                });
            }
        });

        it('should neither retry nor accept a 404 on upserts', async () => {
            const requestSpy: MockInstance = vi.spyOn(httpService, 'request');

            const result: Result<void, unknown> = await sut.upsertPerson(
                createRegistry(`${server.url}/unknown-prefix`),
                'person-1',
                new PersonInfoPersonDtoV2({ familienname: 'Test', vorname: 'Anna', familiennamen: 'Test' }),
            );

            expectPushError(result);
            expect(requestSpy).toHaveBeenCalledTimes(1);
        });

        it.each([408, 429, 500, 503])('should retry on status %s and succeed afterwards', async (status: number) => {
            const requestSpy: MockInstance = vi
                .spyOn(httpService, 'request')
                .mockReturnValueOnce(throwError(() => createAxiosError(status)));

            const result: Result<void, unknown> = await sut.deletePerson(registry, 'person-1');

            expect(result.ok).toBe(true);
            expect(requestSpy).toHaveBeenCalledTimes(2);
        });

        it('should neither retry nor accept other client errors on deletions', async () => {
            const requestSpy: MockInstance = vi
                .spyOn(httpService, 'request')
                .mockReturnValue(throwError(() => createAxiosError(400)));

            const result: Result<void, unknown> = await sut.deletePerson(registry, 'person-1');

            expect(result.ok).toBe(false);
            expect(requestSpy).toHaveBeenCalledTimes(1);
        });

        it.each([
            ['person', 404],
            ['person', 410],
            ['personenkontext', 404],
            ['personenkontext', 410],
        ])('should treat deleting an unknown %s (status %s) as success', async (resource: string, status: number) => {
            const requestSpy: MockInstance = vi
                .spyOn(httpService, 'request')
                .mockReturnValue(throwError(() => createAxiosError(status)));

            const result: Result<void, unknown> =
                resource === 'person'
                    ? await sut.deletePerson(registry, 'person-1')
                    : await sut.deletePersonenkontext(registry, 'person-1', 'kontext-1');

            expect(result.ok).toBe(true);
            expect(requestSpy).toHaveBeenCalledTimes(1);
        });

        it('should retry on non-http errors', async () => {
            const requestSpy: MockInstance = vi
                .spyOn(httpService, 'request')
                .mockReturnValueOnce(throwError(() => new Error('boom')))
                .mockReturnValueOnce(of({} as AxiosResponse));

            const result: Result<void, unknown> = await sut.deletePerson(registry, 'person-1');

            expect(result.ok).toBe(true);
            expect(requestSpy).toHaveBeenCalledTimes(2);
        });
    });

    describe('concurrency limit', () => {
        let limitedSut: SchulconnexPushApiClient;
        let limitedRegistry: SchulconnexPushRegistry<true>;
        let inFlight: number;
        let maxInFlight: number;
        let pending: Subject<AxiosResponse>[];

        function createLimitedRegistry(
            id: string,
            maxConcurrentRequests: number,
            updatedAt: Date = new Date('2026-01-01T00:00:00.000Z'),
        ): SchulconnexPushRegistry<true> {
            return SchulconnexPushRegistry.construct(
                id,
                new Date('2026-01-01T00:00:00.000Z'),
                updatedAt,
                'service-provider-1',
                server.url,
                maxConcurrentRequests,
            );
        }

        /** Completes the oldest pending request */
        function completeNext(): void {
            const request: Subject<AxiosResponse> = pending.shift()!;
            request.next({} as AxiosResponse);
            request.complete();
        }

        async function settle(): Promise<void> {
            await new Promise<void>((resolve: () => void): void => {
                setImmediate(resolve);
            });
        }

        beforeEach(() => {
            const config: SchulconnexConfig = {
                LIMIT_PERSONENINFO: 1,
                PUSH_MAX_ATTEMPTS: 2,
                PUSH_RETRY_DELAY_MS: 20,
                PUSH_REQUEST_TIMEOUT_MS: 200,
                PUSH_MAX_BATCH_SIZE: 1,
            };
            limitedSut = new SchulconnexPushApiClient(httpService, loggerMock, {
                getOrThrow: () => config,
            } as unknown as ConfigService<ServerConfig>);
            limitedRegistry = createLimitedRegistry('registry-limited', 2);
            inFlight = 0;
            maxInFlight = 0;
            pending = [];
            vi.spyOn(httpService, 'request').mockImplementation(() => {
                const request: Subject<AxiosResponse> = new Subject();
                inFlight++;
                maxInFlight = Math.max(maxInFlight, inFlight);
                pending.push(request);
                return request.pipe(finalize(() => inFlight--));
            });
        });

        it('should send at most maxConcurrentRequests requests to a registry at the same time', async () => {
            const results: Promise<Result<void, unknown>[]> = Promise.all(
                ['person-1', 'person-2', 'person-3', 'person-4', 'person-5'].map((personId: string) =>
                    limitedSut.deletePerson(limitedRegistry, personId),
                ),
            );
            await settle();

            expect(httpService.request).toHaveBeenCalledTimes(2);

            completeNext();
            await settle();

            expect(httpService.request).toHaveBeenCalledTimes(3);

            while (pending.length > 0) {
                completeNext();
                // eslint-disable-next-line no-await-in-loop
                await settle();
            }

            await expect(results).resolves.toEqual(Array(5).fill(Ok()));
            expect(maxInFlight).toBe(2);
        });

        it('should free the slot while waiting for a retry', async () => {
            const singleSlot: SchulconnexPushRegistry<true> = createLimitedRegistry('registry-single', 1);
            vi.mocked(httpService.request).mockImplementationOnce(() => throwError(() => createAxiosError(503)));

            const retried: Promise<Result<void, unknown>> = limitedSut.deletePerson(singleSlot, 'person-1');
            await settle();
            const other: Promise<Result<void, unknown>> = limitedSut.deletePerson(singleSlot, 'person-2');
            await settle();

            // The second request got the slot during the retry delay of the first one
            expect(httpService.request).toHaveBeenCalledTimes(2);
            completeNext();
            await vi.waitFor(() => expect(httpService.request).toHaveBeenCalledTimes(3));
            completeNext();

            await expect(Promise.all([retried, other])).resolves.toEqual([Ok(), Ok()]);
        });

        it('should limit each registry independently', async () => {
            const otherRegistry: SchulconnexPushRegistry<true> = createLimitedRegistry('registry-other', 2);

            const results: Promise<Result<void, unknown>[]> = Promise.all([
                limitedSut.deletePerson(limitedRegistry, 'person-1'),
                limitedSut.deletePerson(limitedRegistry, 'person-2'),
                limitedSut.deletePerson(otherRegistry, 'person-1'),
                limitedSut.deletePerson(otherRegistry, 'person-2'),
            ]);
            await settle();

            expect(httpService.request).toHaveBeenCalledTimes(4);

            while (pending.length > 0) {
                completeNext();
            }
            await expect(results).resolves.toEqual(Array(4).fill(Ok()));
        });

        it('should apply the limit of a newer registry snapshot to running and waiting requests', async () => {
            const oldSnapshot: SchulconnexPushRegistry<true> = createLimitedRegistry('registry-changed', 1);
            const newSnapshot: SchulconnexPushRegistry<true> = createLimitedRegistry(
                'registry-changed',
                2,
                new Date('2026-02-01T00:00:00.000Z'),
            );

            const results: Promise<Result<void, unknown>[]> = Promise.all([
                limitedSut.deletePerson(oldSnapshot, 'person-1'),
                limitedSut.deletePerson(oldSnapshot, 'person-2'),
                limitedSut.deletePerson(oldSnapshot, 'person-3'),
            ]);
            await settle();

            expect(httpService.request).toHaveBeenCalledTimes(1);

            // The newer snapshot raises the limit for the waiting requests as well
            const newer: Promise<Result<void, unknown>> = limitedSut.deletePerson(newSnapshot, 'person-4');
            await settle();

            expect(httpService.request).toHaveBeenCalledTimes(2);
            expect(maxInFlight).toBe(2);

            while (pending.length > 0) {
                completeNext();
                // eslint-disable-next-line no-await-in-loop
                await settle();
            }
            await expect(Promise.all([results, newer])).resolves.toEqual([Array(3).fill(Ok()), Ok()]);
        });

        it('should not revert to the limit of an older registry snapshot', async () => {
            const oldSnapshot: SchulconnexPushRegistry<true> = createLimitedRegistry('registry-stale', 1);
            const newSnapshot: SchulconnexPushRegistry<true> = createLimitedRegistry(
                'registry-stale',
                2,
                new Date('2026-02-01T00:00:00.000Z'),
            );

            const newer: Promise<Result<void, unknown>> = limitedSut.deletePerson(newSnapshot, 'person-1');
            await settle();
            const stale: Promise<Result<void, unknown>> = limitedSut.deletePerson(oldSnapshot, 'person-2');
            await settle();

            // A stale limit of 1 would keep the second request waiting
            expect(httpService.request).toHaveBeenCalledTimes(2);

            while (pending.length > 0) {
                completeNext();
            }
            await expect(Promise.all([newer, stale])).resolves.toEqual([Ok(), Ok()]);
        });

        it('should keep counting requests when old and new snapshots alternate', async () => {
            const oldSnapshot: SchulconnexPushRegistry<true> = createLimitedRegistry('registry-alternating', 1);
            const newSnapshot: SchulconnexPushRegistry<true> = createLimitedRegistry(
                'registry-alternating',
                2,
                new Date('2026-02-01T00:00:00.000Z'),
            );

            const results: Promise<Result<void, unknown>[]> = Promise.all(
                ['person-1', 'person-2', 'person-3', 'person-4', 'person-5', 'person-6'].map(
                    (personId: string, index: number) =>
                        limitedSut.deletePerson(index % 2 === 0 ? newSnapshot : oldSnapshot, personId),
                ),
            );
            await settle();

            expect(httpService.request).toHaveBeenCalledTimes(2);

            while (pending.length > 0) {
                completeNext();
                // eslint-disable-next-line no-await-in-loop
                await settle();
            }

            await expect(results).resolves.toEqual(Array(6).fill(Ok()));
            expect(maxInFlight).toBe(2);
        });
    });
});
