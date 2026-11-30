import { DomainError } from '../../../shared/error/domain.error.js';

export class KafkaPublishFailedError extends DomainError {
    public constructor(message: string, details?: unknown[] | Record<string, undefined>) {
        super(message, 'KAFKA_PUBLISH_FAILED', details);
    }
}
