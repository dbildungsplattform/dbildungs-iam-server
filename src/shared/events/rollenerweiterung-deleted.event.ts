import {
    type OrganisationID,
    type PersonenkontextID,
    type PersonID,
    type RolleID,
    type ServiceProviderID,
} from '../types/aggregate-ids.types.js';
import { BaseEvent } from './base-event.js';

/** A person with the non-Klasse Personenkontexte the deleted Rollenerweiterung applied to */
export type RollenerweiterungAffectedPerson = {
    personId: PersonID;
    personenkontextIds: PersonenkontextID[];
};

/** Keeps a single event well below the Kafka message size limit */
export const ROLLENERWEITERUNG_DELETED_EVENT_MAX_AFFECTED_PERSONS: number = 500;

export class RollenerweiterungDeletedEvent extends BaseEvent {
    public constructor(
        public organisationId: OrganisationID,
        public rolleId: RolleID,
        public serviceProviderId: ServiceProviderID,
        /**
         * Persons affected at deletion time, captured before the Rollenerweiterung was deleted, as their
         * Personenkontexte may be deleted before the event is processed. Undefined for events created before
         * this property existed.
         */
        public affected?: RollenerweiterungAffectedPerson[],
        /** The affected persons are split into several events; part is 1-based */
        public part?: number,
        public parts?: number,
    ) {
        super();
    }
}

/**
 * Splits the affected persons into chunks and calls create once per part, so every deletion yields at least one
 * event, even without affected persons.
 */
export function createRollenerweiterungDeletedEventParts<Event extends RollenerweiterungDeletedEvent>(
    affected: RollenerweiterungAffectedPerson[],
    create: (chunk: RollenerweiterungAffectedPerson[], part: number, parts: number) => Event,
): Event[] {
    const parts: number = Math.max(
        1,
        Math.ceil(affected.length / ROLLENERWEITERUNG_DELETED_EVENT_MAX_AFFECTED_PERSONS),
    );

    return Array.from({ length: parts }, (_: unknown, index: number) =>
        create(
            affected.slice(
                index * ROLLENERWEITERUNG_DELETED_EVENT_MAX_AFFECTED_PERSONS,
                (index + 1) * ROLLENERWEITERUNG_DELETED_EVENT_MAX_AFFECTED_PERSONS,
            ),
            index + 1,
            parts,
        ),
    );
}
