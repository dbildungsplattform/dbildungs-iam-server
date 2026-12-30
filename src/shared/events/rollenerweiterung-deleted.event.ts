import {
    type OrganisationID,
    type PersonenkontextID,
    type PersonID,
    type RolleID,
    type ServiceProviderID,
} from '../types/aggregate-ids.types.js';
import { BaseEvent } from './base-event.js';

export type RollenerweiterungAffectedPerson = {
    personId: PersonID;
    kontextIds: PersonenkontextID[];
};

export class RollenerweiterungDeletedEvent extends BaseEvent {
    public constructor(
        public organisationId: OrganisationID,
        public rolleId: RolleID,
        public serviceProviderId: ServiceProviderID,
        /**
         * Non-Klasse Personenkontexte the Rollenerweiterung applied to, captured before it was deleted.
         * Lets consumers clean up kontexte that are deleted before the event is processed.
         * Optional, because events created before this field existed may still be consumed from Kafka.
         */
        public affectedPersonen?: RollenerweiterungAffectedPerson[],
    ) {
        super();
    }
}
