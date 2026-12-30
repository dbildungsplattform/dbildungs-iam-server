import { DomainError } from '../../../shared/error/domain.error.js';

export class KafkaPublishError extends DomainError {
    public constructor(message: string, details?: unknown[] | Record<string, undefined>) {
        super(`Kafka publishing failed: ${message}`, 'KAFKA_PUBLISH_FAILED', details);
    }
}
