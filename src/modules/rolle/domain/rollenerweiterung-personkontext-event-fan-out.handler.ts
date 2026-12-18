/* eslint-disable no-await-in-loop */
import { EntityManager } from '@mikro-orm/core';
import { EnsureRequestContext } from '@mikro-orm/decorators/legacy';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { EventHandler } from '../../../core/eventbus/decorators/event-handler.decorator.js';
import { KafkaEventHandler } from '../../../core/eventbus/decorators/kafka-event-handler.decorator.js';
import {
    EventRoutingLegacyKafkaService,
    LegacyKafkaEventPair,
} from '../../../core/eventbus/services/event-routing-legacy-kafka.service.js';
import { ClassLogger } from '../../../core/logging/class-logger.js';
import { SchulconnexConfig } from '../../../shared/config/schulconnex.config.js';
import { ServerConfig } from '../../../shared/config/server.config.js';
import { KafkaRollenerweiterungCreatedPersonkontextEvent } from '../../../shared/events/kafka-rollenerweiterung-created-personkontext.event.js';
import { KafkaRollenerweiterungCreatedEvent } from '../../../shared/events/kafka-rollenerweiterung-created.event.js';
import { KafkaRollenerweiterungDeletedPersonkontextEvent } from '../../../shared/events/kafka-rollenerweiterung-deleted-personkontext.event.js';
import { KafkaRollenerweiterungDeletedEvent } from '../../../shared/events/kafka-rollenerweiterung-deleted.event.js';
import { RollenerweiterungCreatedPersonkontextEvent } from '../../../shared/events/rollenerweiterung-created-personkontext.event.js';
import { RollenerweiterungCreatedEvent } from '../../../shared/events/rollenerweiterung-created.event.js';
import { RollenerweiterungDeletedPersonkontextEvent } from '../../../shared/events/rollenerweiterung-deleted-personkontext.event.js';
import {
    RollenerweiterungAffectedPerson,
    RollenerweiterungDeletedEvent,
} from '../../../shared/events/rollenerweiterung-deleted.event.js';
import { PersonenkontextID, PersonID } from '../../../shared/types/aggregate-ids.types.js';
import { DomainError } from '../../../shared/error/domain.error.js';
import { Ok } from '../../../shared/util/result.js';
import { DBiamPersonenkontextRepo } from '../../personenkontext/persistence/dbiam-personenkontext.repo.js';

type RollenerweiterungEvent = RollenerweiterungCreatedEvent | RollenerweiterungDeletedEvent;

/**
 * Derives one person-specific event per person holding the rolle in a non-Klasse kontext at the organisation
 * or below it, so consumers like the Schulconnex push can process every person separately.
 */
@Injectable()
export class RollenerweiterungPersonkontextEventFanOutHandler {
    private readonly batchSize: number;

    public constructor(
        private readonly logger: ClassLogger,
        private readonly personenkontextRepo: DBiamPersonenkontextRepo,
        private readonly eventService: EventRoutingLegacyKafkaService,
        private readonly em: EntityManager,
        configService: ConfigService<ServerConfig>,
    ) {
        this.batchSize =
            configService.getOrThrow<SchulconnexConfig>('SCHULCONNEX').PUSH_ROLLENERWEITERUNG_FAN_OUT_BATCH_SIZE;
    }

    @KafkaEventHandler(KafkaRollenerweiterungCreatedEvent)
    @EventHandler(RollenerweiterungCreatedEvent)
    @EnsureRequestContext((handler: RollenerweiterungPersonkontextEventFanOutHandler) => handler.em)
    public async handleRollenerweiterungCreatedEvent(
        event: RollenerweiterungCreatedEvent,
        keepAlive?: () => void,
        signal?: AbortSignal,
    ): Promise<Result<void, DomainError>> {
        return this.fanOut(
            event,
            (personId: PersonID) => ({
                legacyEvent: new RollenerweiterungCreatedPersonkontextEvent(
                    personId,
                    event.organisationId,
                    event.rolleId,
                    event.serviceProviderId,
                ),
                kafkaEvent: new KafkaRollenerweiterungCreatedPersonkontextEvent(
                    personId,
                    event.organisationId,
                    event.rolleId,
                    event.serviceProviderId,
                ),
            }),
            keepAlive,
            signal,
        );
    }

    /**
     * Persons captured when the Rollenerweiterung was deleted are published first, with their kontext IDs, so
     * kontexte deleted in the meantime are still cleaned up. Persons found in the current state but not captured
     * (e.g. events created before the capture existed) are published without kontext IDs.
     */
    @KafkaEventHandler(KafkaRollenerweiterungDeletedEvent)
    @EventHandler(RollenerweiterungDeletedEvent)
    @EnsureRequestContext((handler: RollenerweiterungPersonkontextEventFanOutHandler) => handler.em)
    public async handleRollenerweiterungDeletedEvent(
        event: RollenerweiterungDeletedEvent,
        keepAlive?: () => void,
        signal?: AbortSignal,
    ): Promise<Result<void, DomainError>> {
        const createEventPair = (personId: PersonID, kontextIds?: PersonenkontextID[]): LegacyKafkaEventPair => ({
            legacyEvent: new RollenerweiterungDeletedPersonkontextEvent(
                personId,
                event.organisationId,
                event.rolleId,
                event.serviceProviderId,
                kontextIds,
            ),
            kafkaEvent: new KafkaRollenerweiterungDeletedPersonkontextEvent(
                personId,
                event.organisationId,
                event.rolleId,
                event.serviceProviderId,
                kontextIds,
            ),
        });

        const affectedPersonen: RollenerweiterungAffectedPerson[] = event.affectedPersonen ?? [];

        for (let start: number = 0; start < affectedPersonen.length; start += this.batchSize) {
            signal?.throwIfAborted();

            const published: Result<void, DomainError> = await this.eventService.publishMultipleOrFail(
                affectedPersonen
                    .slice(start, start + this.batchSize)
                    .map((affected: RollenerweiterungAffectedPerson) =>
                        createEventPair(affected.personId, affected.kontextIds),
                    ),
            );
            if (!published.ok) {
                this.logger.logUnknownAsError(
                    `[EventID: ${event.eventID}] Publishing captured person events failed after ${start} persons`,
                    published.error,
                );
                return published;
            }
            keepAlive?.();
        }

        return this.fanOut(
            event,
            (personId: PersonID) => createEventPair(personId),
            keepAlive,
            signal,
            new Set(affectedPersonen.map((affected: RollenerweiterungAffectedPerson) => affected.personId)),
        );
    }

    private async fanOut(
        event: RollenerweiterungEvent,
        createEventPair: (personId: PersonID) => LegacyKafkaEventPair,
        keepAlive?: () => void,
        signal?: AbortSignal,
        excludedPersonIds: Set<PersonID> = new Set(),
    ): Promise<Result<void, DomainError>> {
        const logPrefix: string = `[EventID: ${event.eventID}]`;
        this.logger.info(
            `${logPrefix} Received ${event.constructor.name}, orga ${event.organisationId}, rolle ${event.rolleId}, sp ${event.serviceProviderId}`,
        );

        let publishedCount: number = 0;
        let afterPersonId: PersonID | undefined;
        let personIds: PersonID[];

        do {
            signal?.throwIfAborted();

            personIds = await this.personenkontextRepo.findPersonIdsWithNonKlassenKontextWithRolleInOrganisationTree(
                event.organisationId,
                event.rolleId,
                this.batchSize,
                afterPersonId,
            );

            // Await every batch: the source event must not be acknowledged before its person events reached Kafka
            const pairs: LegacyKafkaEventPair[] = personIds
                .filter((personId: PersonID) => !excludedPersonIds.has(personId))
                .map((personId: PersonID) => createEventPair(personId));
            signal?.throwIfAborted();
            const published: Result<void, DomainError> = await this.eventService.publishMultipleOrFail(pairs);
            if (!published.ok) {
                this.logger.logUnknownAsError(
                    `${logPrefix} Publishing person events failed after ${publishedCount} persons`,
                    published.error,
                );
                return published;
            }
            publishedCount += pairs.length;
            keepAlive?.();

            afterPersonId = personIds.at(-1);
        } while (personIds.length >= this.batchSize);

        this.logger.info(`${logPrefix} Published person events for ${publishedCount + excludedPersonIds.size} persons`);

        return Ok();
    }
}
