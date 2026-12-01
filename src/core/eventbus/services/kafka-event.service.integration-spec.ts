import { KafkaJS } from '@confluentinc/kafka-javascript';
import { ConfigService } from '@nestjs/config';
import { KafkaContainer, type StartedKafkaContainer } from '@testcontainers/kafka';
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import { createMock } from '../../../../test/utils/createMock.js';
import { DEFAULT_TIMEOUT_FOR_TESTCONTAINERS } from '../../../../test/utils/timeouts.js';
import { type KafkaConfig } from '../../../shared/config/kafka.config.js';
import { KafkaPersonDeletedEvent } from '../../../shared/events/kafka-person-deleted.event.js';
import { ClassLogger } from '../../logging/class-logger.js';
import { KafkaEventMapping } from '../types/kafka-event-mapping.js';
import { KafkaEventService } from './kafka-event.service.js';

type Kafka = KafkaJS.Kafka;

const KAFKA_PORT: number = 9093;
const TOPIC_PREFIX: string = 'it.';
const PROBE_USERNAME: string = 'probe';
const WAIT_TIMEOUT: number = 30_000;
const SESSION_TIMEOUT: number = 6000;

const USER_DLQ_TOPIC: string = TOPIC_PREFIX + KafkaEventMapping['user.deleted'].topicDlq;

function createKafka(bootstrapServers: string): Kafka {
    return new KafkaJS.Kafka({
        'bootstrap.servers': bootstrapServers,
        kafkaJS: { brokers: [], logLevel: KafkaJS.logLevel.NOTHING },
    });
}

function createService(bootstrapServers: string, groupId: string): KafkaEventService {
    if (SESSION_TIMEOUT < 6000) {
        throw new Error('kafka refuses Session Timeouts below 6000, which makes the tests fail with a bad error message.')
    }

    const kafkaConfig: KafkaConfig = {
        BROKER: bootstrapServers,
        GROUP_ID: groupId,
        SESSION_TIMEOUT,
        HEARTBEAT_INTERVAL: 1000,
        TOPIC_PREFIX,
        USER_TOPIC: 'user-topic',
        USER_DLQ_TOPIC: 'user-dlq-topic',
        ENABLED: true,
        SSL_ENABLED: false,
        SSL_CA_PATH: undefined,
        SSL_CERT_PATH: undefined,
        SSL_KEY_PATH: undefined,
    };

    return new KafkaEventService(
        createMock(ClassLogger),
        createKafka(bootstrapServers),
        new ConfigService({ KAFKA: kafkaConfig }),
    );
}

async function createTopics(bootstrapServers: string): Promise<void> {
    const admin: KafkaJS.Admin = createKafka(bootstrapServers).admin();
    await admin.connect();
    const topics: string[] = Object.values(KafkaEventMapping).flatMap(
        ({ topic, topicDlq }: { topic: string; topicDlq: string }) => [TOPIC_PREFIX + topic, TOPIC_PREFIX + topicDlq],
    );
    await admin.createTopics({
        topics: [...new Set(topics)].map((topic: string) => ({ topic, numPartitions: 1 })),
    });
    await admin.disconnect();
}

// A new consumer group starts at the end of the topic, so probes are published until the consumer is assigned
    async function publishProbesUntilConsumed(service: KafkaEventService, isConsumed: () => boolean): Promise<void> {
        await vi.waitFor(
            async () => {
                await service.publish(new KafkaPersonDeletedEvent(randomUUID(), PROBE_USERNAME));
                expect(isConsumed()).toBe(true);
            },
            { timeout: WAIT_TIMEOUT, interval: 500 },
        );
    }

describe('KafkaEventService with a running Kafka broker', () => {
    let container: StartedKafkaContainer;
    let bootstrapServers: string;
    let groupId: string;

    async function countMessages(topic: string): Promise<number> {
        const admin: KafkaJS.Admin = createKafka(bootstrapServers).admin();
        await admin.connect();
        const offsets: Awaited<ReturnType<KafkaJS.Admin['fetchTopicOffsets']>> = await admin.fetchTopicOffsets(topic);
        await admin.disconnect();
        return offsets.reduce(
            (sum: number, { high, low }: { high: string; low: string }) => sum + Number(high) - Number(low),
            0,
        );
    }

    beforeAll(async () => {
        container = await new KafkaContainer('confluentinc/cp-kafka:8.0.0').withKraft().start();
        bootstrapServers = `${container.getHost()}:${container.getMappedPort(KAFKA_PORT)}`;
        await createTopics(bootstrapServers);
    }, DEFAULT_TIMEOUT_FOR_TESTCONTAINERS * 5);

    afterAll(async () => {
        await container.stop();
    });

    describe('when the service is shut down while a handler is still running', () => {
        const interruptedEvent: KafkaPersonDeletedEvent = new KafkaPersonDeletedEvent(randomUUID(), 'interrupted');
        const redeliveredUsernames: string[] = [];
        let redeliveredEventIds: string[];
        let restartedService: KafkaEventService;

        beforeAll(async () => {
            groupId = `group-${randomUUID()}`;
            redeliveredEventIds = [];

            const firstService: KafkaEventService = createService(bootstrapServers, groupId);
            let consumerReady: boolean = false;
            let interruptedHandlerStarted: boolean = false;

            firstService.subscribe(
                KafkaPersonDeletedEvent,
                (event: KafkaPersonDeletedEvent, _keepAlive: () => void, signal: AbortSignal) => {
                    if (event.username === PROBE_USERNAME) {
                        consumerReady = true;
                        return;
                    }
                    interruptedHandlerStarted = true;
                    return new Promise<void>((_resolve: () => void, reject: (reason: Error) => void) => {
                        signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
                    });
                },
            );
            await firstService.onModuleInit();

            await publishProbesUntilConsumed(firstService, () => consumerReady);

            await firstService.publish(interruptedEvent);
            await vi.waitFor(() => expect(interruptedHandlerStarted).toBe(true), { timeout: WAIT_TIMEOUT });

            await firstService.onModuleDestroy();

            restartedService = createService(bootstrapServers, groupId);
            restartedService.subscribe(KafkaPersonDeletedEvent, (event: KafkaPersonDeletedEvent) => {
                redeliveredEventIds.push(event.eventID);
                redeliveredUsernames.push(event.username);
            });
            await restartedService.onModuleInit();
            await vi.waitFor(() => expect(redeliveredEventIds.length).toBeGreaterThan(0), { timeout: WAIT_TIMEOUT });
        }, DEFAULT_TIMEOUT_FOR_TESTCONTAINERS * 3);

        afterAll(async () => {
            await restartedService.onModuleDestroy();
        });

        it('should redeliver the interrupted message to a service of the same consumer group', () => {
            expect(redeliveredEventIds).toContain(interruptedEvent.eventID);
        });

        it('should only redeliver the interrupted message', () => {
            expect(redeliveredUsernames).toEqual(['interrupted']);
        });

        it('should not publish the interrupted message to the DLQ', async () => {
            await expect(countMessages(USER_DLQ_TOPIC)).resolves.toBe(0);
        });
    });

    describe('when a handler runs longer than the session timeout', () => {
        const slowDuration: number = SESSION_TIMEOUT + 3000;
        const processedUsernames: string[] = [];
        let slowHandlerDuration: number;
        let service: KafkaEventService;

        beforeAll(async () => {
            groupId = `group-${randomUUID()}`;
            service = createService(bootstrapServers, groupId);
            let consumerReady: boolean = false;
            let slowHandlerStarted: number | undefined;

            service.subscribe(KafkaPersonDeletedEvent, async (event: KafkaPersonDeletedEvent) => {
                if (event.username === PROBE_USERNAME) {
                    consumerReady = true;
                    return;
                }
                if (event.username === 'slow') {
                    slowHandlerStarted = Date.now();
                    await new Promise((resolve: (value: unknown) => void) => {
                        setTimeout(resolve, slowDuration);
                    });
                    slowHandlerDuration = Date.now() - slowHandlerStarted;
                }
                processedUsernames.push(event.username);
            });
            await service.onModuleInit();
            await publishProbesUntilConsumed(service, () => consumerReady);

            await service.publish(new KafkaPersonDeletedEvent(randomUUID(), 'slow'));
            await vi.waitFor(() => expect(processedUsernames).toContain('slow'), { timeout: WAIT_TIMEOUT });

            await service.publish(new KafkaPersonDeletedEvent(randomUUID(), 'next'));
            await vi.waitFor(() => expect(processedUsernames).toContain('next'), { timeout: WAIT_TIMEOUT });
        }, DEFAULT_TIMEOUT_FOR_TESTCONTAINERS * 3);

        afterAll(async () => {
            await service.onModuleDestroy();
        });

        it('should run the handler beyond the session timeout', () => {
            expect(slowHandlerDuration).toBeGreaterThan(SESSION_TIMEOUT);
        });

        it('should consume the next message without replaying the slow one', () => {
            // A lost consumer assignment would redeliver the slow message before the next one
            expect(processedUsernames).toEqual(['slow', 'next']);
        });

        it('should not publish the slow message to the DLQ', async () => {
            await expect(countMessages(USER_DLQ_TOPIC)).resolves.toBe(0);
        });
    });
});
