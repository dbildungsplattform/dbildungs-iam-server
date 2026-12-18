import { faker } from '@faker-js/faker';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { createMock, type DeepMocked } from '../../../../test/utils/createMock.js';
import { ConfigTestModule, DatabaseTestModule, LoggingTestModule } from '../../../../test/utils/index.js';
import {
    EventRoutingLegacyKafkaService,
    type LegacyKafkaEventPair,
} from '../../../core/eventbus/services/event-routing-legacy-kafka.service.js';
import { KafkaPublishError } from '../../../core/eventbus/error/kafka-publish.error.js';
import { ClassLogger } from '../../../core/logging/class-logger.js';
import { type DomainError } from '../../../shared/error/domain.error.js';
import { Err, Ok } from '../../../shared/util/result.js';
import { KafkaRollenerweiterungCreatedPersonkontextEvent } from '../../../shared/events/kafka-rollenerweiterung-created-personkontext.event.js';
import { KafkaRollenerweiterungDeletedPersonkontextEvent } from '../../../shared/events/kafka-rollenerweiterung-deleted-personkontext.event.js';
import { RollenerweiterungCreatedPersonkontextEvent } from '../../../shared/events/rollenerweiterung-created-personkontext.event.js';
import { RollenerweiterungCreatedEvent } from '../../../shared/events/rollenerweiterung-created.event.js';
import { RollenerweiterungDeletedPersonkontextEvent } from '../../../shared/events/rollenerweiterung-deleted-personkontext.event.js';
import {
    type RollenerweiterungAffectedPerson,
    RollenerweiterungDeletedEvent,
} from '../../../shared/events/rollenerweiterung-deleted.event.js';
import { type PersonID } from '../../../shared/types/aggregate-ids.types.js';
import { DBiamPersonenkontextRepo } from '../../personenkontext/persistence/dbiam-personenkontext.repo.js';
import {
    ROLLENERWEITERUNG_FAN_OUT_BATCH_SIZE,
    RollenerweiterungPersonkontextEventFanOutHandler,
} from './rollenerweiterung-personkontext-event-fan-out.handler.js';

describe('RollenerweiterungPersonkontextEventFanOutHandler', () => {
    let module: TestingModule;
    let sut: RollenerweiterungPersonkontextEventFanOutHandler;
    let personenkontextRepoMock: DeepMocked<DBiamPersonenkontextRepo>;
    let eventServiceMock: DeepMocked<EventRoutingLegacyKafkaService>;
    let loggerMock: DeepMocked<ClassLogger>;

    const organisationId: string = faker.string.uuid();
    const rolleId: string = faker.string.uuid();
    const serviceProviderId: string = faker.string.uuid();

    function createPersonIds(count: number): PersonID[] {
        return Array.from({ length: count }, () => faker.string.uuid());
    }

    beforeAll(async () => {
        module = await Test.createTestingModule({
            imports: [ConfigTestModule, DatabaseTestModule.forRoot(), LoggingTestModule],
            providers: [
                RollenerweiterungPersonkontextEventFanOutHandler,
                { provide: DBiamPersonenkontextRepo, useValue: createMock(DBiamPersonenkontextRepo) },
                { provide: EventRoutingLegacyKafkaService, useValue: createMock(EventRoutingLegacyKafkaService) },
            ],
        }).compile();

        sut = module.get(RollenerweiterungPersonkontextEventFanOutHandler);
        personenkontextRepoMock = module.get(DBiamPersonenkontextRepo);
        eventServiceMock = module.get(EventRoutingLegacyKafkaService);
        loggerMock = module.get(ClassLogger);
    });

    afterAll(async () => {
        await module.close();
    });

    beforeEach(() => {
        vi.resetAllMocks();
        eventServiceMock.publishMultipleOrFail.mockResolvedValue(Ok());
    });

    describe('handleRollenerweiterungCreatedEvent', () => {
        it('should publish one created personkontext event per affected person', async () => {
            const personIds: PersonID[] = createPersonIds(2);
            personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree.mockResolvedValueOnce(
                personIds,
            );

            const result: Result<void, DomainError> = await sut.handleRollenerweiterungCreatedEvent(
                new RollenerweiterungCreatedEvent(organisationId, rolleId, serviceProviderId),
            );

            expect(result).toEqual(Ok());
            expect(
                personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree,
            ).toHaveBeenCalledWith(organisationId, rolleId, ROLLENERWEITERUNG_FAN_OUT_BATCH_SIZE, undefined);
            const pairs: LegacyKafkaEventPair[] = eventServiceMock.publishMultipleOrFail.mock.calls[0]![0];
            expect(pairs).toHaveLength(2);
            pairs.forEach((pair: LegacyKafkaEventPair, index: number) => {
                const expected: object = { personId: personIds[index], organisationId, rolleId, serviceProviderId };
                expect(pair.legacyEvent).toBeInstanceOf(RollenerweiterungCreatedPersonkontextEvent);
                expect(pair.legacyEvent).toMatchObject(expected);
                expect(pair.kafkaEvent).toBeInstanceOf(KafkaRollenerweiterungCreatedPersonkontextEvent);
                expect(pair.kafkaEvent).toMatchObject(expected);
            });
            expect(loggerMock.info).toHaveBeenCalledWith(expect.stringContaining('for 2 persons'));
        });
    });

    describe('handleRollenerweiterungDeletedEvent', () => {
        it('should publish one deleted personkontext event per affected person', async () => {
            const personIds: PersonID[] = createPersonIds(1);
            personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree.mockResolvedValueOnce(
                personIds,
            );

            await sut.handleRollenerweiterungDeletedEvent(
                new RollenerweiterungDeletedEvent(organisationId, rolleId, serviceProviderId),
            );

            const pairs: LegacyKafkaEventPair[] = eventServiceMock.publishMultipleOrFail.mock.calls[0]![0];
            expect(pairs).toHaveLength(1);
            expect(pairs[0]!.legacyEvent).toBeInstanceOf(RollenerweiterungDeletedPersonkontextEvent);
            expect(pairs[0]!.legacyEvent).toMatchObject({
                personId: personIds[0],
                organisationId,
                rolleId,
                serviceProviderId,
            });
            expect(pairs[0]!.kafkaEvent).toBeInstanceOf(KafkaRollenerweiterungDeletedPersonkontextEvent);
            expect(pairs[0]!.kafkaEvent).toMatchObject({
                personId: personIds[0],
                organisationId,
                rolleId,
                serviceProviderId,
            });
        });
        describe('with persons captured before the deletion', () => {
            it('should publish captured persons with their kontext IDs and skip them in the current state', async () => {
                const captured: RollenerweiterungAffectedPerson[] = [
                    { personId: 'captured-person', kontextIds: ['deleted-kontext', 'existing-kontext'] },
                ];
                personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree.mockResolvedValueOnce(
                    ['captured-person', 'new-person'],
                );
                const keepAlive: Mock<() => void> = vi.fn();

                const result: Result<void, DomainError> = await sut.handleRollenerweiterungDeletedEvent(
                    new RollenerweiterungDeletedEvent(organisationId, rolleId, serviceProviderId, captured),
                    keepAlive,
                );

                expect(result).toEqual(Ok());
                const capturedPairs: LegacyKafkaEventPair[] = eventServiceMock.publishMultipleOrFail.mock.calls[0]![0];
                expect(capturedPairs).toHaveLength(1);
                expect(capturedPairs[0]!.legacyEvent).toMatchObject({
                    personId: 'captured-person',
                    kontextIds: ['deleted-kontext', 'existing-kontext'],
                });
                expect(capturedPairs[0]!.kafkaEvent).toMatchObject({
                    personId: 'captured-person',
                    kontextIds: ['deleted-kontext', 'existing-kontext'],
                });
                const currentPairs: LegacyKafkaEventPair[] = eventServiceMock.publishMultipleOrFail.mock.calls[1]![0];
                expect(currentPairs).toHaveLength(1);
                expect(currentPairs[0]!.legacyEvent).toMatchObject({ personId: 'new-person', kontextIds: undefined });
                expect(keepAlive).toHaveBeenCalledTimes(2);
            });

            it('should publish captured persons in batches', async () => {
                const captured: RollenerweiterungAffectedPerson[] = createPersonIds(
                    ROLLENERWEITERUNG_FAN_OUT_BATCH_SIZE + 1,
                ).map((personId: PersonID) => ({ personId, kontextIds: [faker.string.uuid()] }));
                personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree.mockResolvedValueOnce(
                    [],
                );

                await sut.handleRollenerweiterungDeletedEvent(
                    new RollenerweiterungDeletedEvent(organisationId, rolleId, serviceProviderId, captured),
                );

                expect(eventServiceMock.publishMultipleOrFail.mock.calls[0]![0]).toHaveLength(
                    ROLLENERWEITERUNG_FAN_OUT_BATCH_SIZE,
                );
                expect(eventServiceMock.publishMultipleOrFail.mock.calls[1]![0]).toHaveLength(1);
            });

            it('should return the error without loading the current state when publishing captured persons fails', async () => {
                const error: DomainError = new KafkaPublishError('publish failed');
                eventServiceMock.publishMultipleOrFail.mockResolvedValueOnce(Err(error));

                const result: Result<void, DomainError> = await sut.handleRollenerweiterungDeletedEvent(
                    new RollenerweiterungDeletedEvent(organisationId, rolleId, serviceProviderId, [
                        { personId: 'captured-person', kontextIds: ['kontext'] },
                    ]),
                );

                expect(result).toEqual(Err(error));
                expect(
                    personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree,
                ).not.toHaveBeenCalled();
            });

            it('should stop before publishing captured persons when the handler was aborted', async () => {
                const controller: AbortController = new AbortController();
                controller.abort(new Error('aborted'));

                await expect(
                    sut.handleRollenerweiterungDeletedEvent(
                        new RollenerweiterungDeletedEvent(organisationId, rolleId, serviceProviderId, [
                            { personId: 'captured-person', kontextIds: ['kontext'] },
                        ]),
                        undefined,
                        controller.signal,
                    ),
                ).rejects.toThrow('aborted');

                expect(eventServiceMock.publishMultipleOrFail).not.toHaveBeenCalled();
            });
        });
    });

    describe('batching', () => {
        it('should page through all affected persons and keep the handler alive per batch', async () => {
            const firstBatch: PersonID[] = createPersonIds(ROLLENERWEITERUNG_FAN_OUT_BATCH_SIZE);
            const secondBatch: PersonID[] = createPersonIds(1);
            personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree
                .mockResolvedValueOnce(firstBatch)
                .mockResolvedValueOnce(secondBatch);
            const keepAlive: Mock<() => void> = vi.fn();

            await sut.handleRollenerweiterungCreatedEvent(
                new RollenerweiterungCreatedEvent(organisationId, rolleId, serviceProviderId),
                keepAlive,
            );

            expect(
                personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree,
            ).toHaveBeenNthCalledWith(
                2,
                organisationId,
                rolleId,
                ROLLENERWEITERUNG_FAN_OUT_BATCH_SIZE,
                firstBatch.at(-1),
            );
            expect(eventServiceMock.publishMultipleOrFail).toHaveBeenCalledTimes(2);
            expect(keepAlive).toHaveBeenCalledTimes(2);
        });

        it('should publish an empty batch and stop when no person is affected', async () => {
            personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree.mockResolvedValueOnce(
                [],
            );

            await sut.handleRollenerweiterungDeletedEvent(
                new RollenerweiterungDeletedEvent(organisationId, rolleId, serviceProviderId),
            );

            expect(
                personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree,
            ).toHaveBeenCalledTimes(1);
            expect(eventServiceMock.publishMultipleOrFail).toHaveBeenCalledWith([]);
        });

        it('should load the next batch only after the previous batch was published', async () => {
            const firstBatch: PersonID[] = createPersonIds(ROLLENERWEITERUNG_FAN_OUT_BATCH_SIZE);
            let resolvePublish: (result: Result<void, DomainError>) => void = () => {};
            personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree
                .mockResolvedValueOnce(firstBatch)
                .mockResolvedValueOnce([]);
            eventServiceMock.publishMultipleOrFail.mockReturnValueOnce(
                new Promise((resolve: (result: Result<void, DomainError>) => void) => {
                    resolvePublish = resolve;
                }),
            );
            const keepAlive: Mock<() => void> = vi.fn();

            const handling: Promise<Result<void, DomainError>> = sut.handleRollenerweiterungCreatedEvent(
                new RollenerweiterungCreatedEvent(organisationId, rolleId, serviceProviderId),
                keepAlive,
            );
            await vi.waitFor(() => expect(eventServiceMock.publishMultipleOrFail).toHaveBeenCalledOnce());

            expect(
                personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree,
            ).toHaveBeenCalledOnce();
            expect(keepAlive).not.toHaveBeenCalled();

            resolvePublish(Ok());

            await expect(handling).resolves.toEqual(Ok());
            expect(
                personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree,
            ).toHaveBeenCalledTimes(2);
        });

        it('should return the error and stop paging when publishing a batch fails', async () => {
            const error: DomainError = new KafkaPublishError('Kafka batch failed');
            personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree.mockResolvedValueOnce(
                createPersonIds(ROLLENERWEITERUNG_FAN_OUT_BATCH_SIZE),
            );
            eventServiceMock.publishMultipleOrFail.mockResolvedValueOnce(Err(error));
            const keepAlive: Mock<() => void> = vi.fn();

            const result: Result<void, DomainError> = await sut.handleRollenerweiterungDeletedEvent(
                new RollenerweiterungDeletedEvent(organisationId, rolleId, serviceProviderId),
                keepAlive,
            );

            expect(result).toEqual(Err(error));
            expect(
                personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree,
            ).toHaveBeenCalledOnce();
            expect(keepAlive).not.toHaveBeenCalled();
            expect(loggerMock.logUnknownAsError).toHaveBeenCalledWith(
                expect.stringContaining('Publishing person events failed after 0 persons'),
                error,
            );
        });

        it('should stop before loading persons when the handler was aborted', async () => {
            const controller: AbortController = new AbortController();
            controller.abort(new Error('aborted'));

            await expect(
                sut.handleRollenerweiterungCreatedEvent(
                    new RollenerweiterungCreatedEvent(organisationId, rolleId, serviceProviderId),
                    undefined,
                    controller.signal,
                ),
            ).rejects.toThrow('aborted');

            expect(
                personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree,
            ).not.toHaveBeenCalled();
            expect(eventServiceMock.publishMultipleOrFail).not.toHaveBeenCalled();
        });

        it('should not publish when aborted while loading persons', async () => {
            const controller: AbortController = new AbortController();
            let resolveQuery: (personIds: PersonID[]) => void = () => {};
            personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree.mockReturnValueOnce(
                new Promise((resolve: (personIds: PersonID[]) => void) => {
                    resolveQuery = resolve;
                }),
            );

            const handling: Promise<Result<void, DomainError>> = sut.handleRollenerweiterungCreatedEvent(
                new RollenerweiterungCreatedEvent(organisationId, rolleId, serviceProviderId),
                undefined,
                controller.signal,
            );
            await vi.waitFor(() =>
                expect(
                    personenkontextRepoMock.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree,
                ).toHaveBeenCalledOnce(),
            );
            controller.abort(new Error('aborted'));
            resolveQuery(createPersonIds(1));

            await expect(handling).rejects.toThrow('aborted');
            expect(eventServiceMock.publishMultipleOrFail).not.toHaveBeenCalled();
        });
    });
});
