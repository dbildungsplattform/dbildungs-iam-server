import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { KafkaEvent } from '../../../shared/events/kafka-event.js';
import { ClassLogger } from '../../logging/class-logger.js';
import { EventService } from './event.service.js';
import { KafkaEventService } from './kafka-event.service.js';
import { BaseEvent } from '../../../shared/events/index.js';
import { ServerConfig } from '../../../shared/config/server.config.js';
import { KafkaConfig } from '../../../shared/config/kafka.config.js';
import { DomainError } from '../../../shared/error/domain.error.js';
import { Ok } from '../../../shared/util/result.js';

export type LegacyKafkaEventPair = {
    legacyEvent: BaseEvent;
    kafkaEvent: KafkaEvent;
};

@Injectable()
export class EventRoutingLegacyKafkaService {
    private readonly kafkaEnabled: boolean;

    public constructor(
        private readonly logger: ClassLogger,
        private readonly eventService: EventService,
        private readonly kafkaEventService: KafkaEventService,
        configService: ConfigService<ServerConfig>,
    ) {
        this.kafkaEnabled = configService.getOrThrow<KafkaConfig>('KAFKA').ENABLED;
    }

    public publishMultiple(pairs: LegacyKafkaEventPair[]): void {
        if (pairs.length === 0) {
            return;
        }

        if (this.kafkaEnabled) {
            this.logger.debug(`Publishing ${pairs.length} events to Kafka as batch`);
            this.kafkaEventService
                .publishMultiple(pairs.map((pair: LegacyKafkaEventPair) => pair.kafkaEvent))
                .catch((err: unknown) => this.logger.logUnknownAsError(`Failed publishing kafka event batch`, err));
        } else {
            for (const pair of pairs) {
                this.logger.debug(`Publishing '${pair.legacyEvent.constructor.name}' to legacy event service`);
                this.eventService.publish(pair.legacyEvent);
            }
        }
    }

    /**
     * Like publishMultiple, but resolves only after the events were published and reports failures.
     * Use it in event handlers, so the source event is not acknowledged before its derived events reached Kafka.
     */
    public async publishMultipleOrFail(pairs: LegacyKafkaEventPair[]): Promise<Result<void, DomainError>> {
        if (pairs.length === 0) {
            return Ok();
        }

        if (this.kafkaEnabled) {
            this.logger.debug(`Publishing ${pairs.length} events to Kafka as batch`);
            return this.kafkaEventService.publishMultipleOrFail(
                pairs.map((pair: LegacyKafkaEventPair) => pair.kafkaEvent),
            );
        }

        for (const pair of pairs) {
            this.logger.debug(`Publishing '${pair.legacyEvent.constructor.name}' to legacy event service`);
            this.eventService.publish(pair.legacyEvent);
        }

        return Ok();
    }

    public publish(legacyEvent: BaseEvent, kafkaEvent?: KafkaEvent): void {
        const legacyEventName: string = legacyEvent.constructor.name;
        const kafkaEventName: string | undefined = kafkaEvent?.constructor.name;

        if (this.kafkaEnabled && kafkaEvent) {
            this.logger.debug(`Publishing '${kafkaEventName}' to Kafka`);
            this.kafkaEventService
                .publish(kafkaEvent)
                .then(() => this.logger.debug(`Successfully published kafka Event`))
                .catch((err: unknown) => this.logger.logUnknownAsError(`Failed publishing kafka event`, err));
        } else {
            this.logger.debug(`Publishing '${legacyEventName}' to legacy event service`);
            this.eventService.publish(legacyEvent);
        }
    }
}
