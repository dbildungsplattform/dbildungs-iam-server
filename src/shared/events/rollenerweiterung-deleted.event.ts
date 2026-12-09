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
    ) {
        super();
    }
}
