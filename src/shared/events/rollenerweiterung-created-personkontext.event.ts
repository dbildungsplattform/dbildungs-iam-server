import {
    type OrganisationID,
    type PersonID,
    type RolleID,
    type ServiceProviderID,
} from '../types/aggregate-ids.types.js';
import { BaseEvent } from './base-event.js';

/**
 * Derived from a RollenerweiterungCreatedEvent for every person holding the rolle at the organisation.
 */
export class RollenerweiterungCreatedPersonkontextEvent extends BaseEvent {
    public constructor(
        public personId: PersonID,
        public organisationId: OrganisationID,
        public rolleId: RolleID,
        public serviceProviderId: ServiceProviderID,
    ) {
        super();
    }
}
