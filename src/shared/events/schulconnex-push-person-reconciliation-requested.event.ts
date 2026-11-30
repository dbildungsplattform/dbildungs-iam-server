import { type PersonID, type ServiceProviderID } from '../types/aggregate-ids.types.js';
import { BaseEvent } from './base-event.js';

/**
 * Requests the Schulconnex push reconciliation of a person with the registries of a service provider, e.g. after a
 * Rollenerweiterung for that service provider changed. Published per person, so the reconciliation is processed in
 * order with all other events of the person.
 */
export class SchulconnexPushPersonReconciliationRequestedEvent extends BaseEvent {
    public constructor(
        public readonly personId: PersonID,
        public readonly serviceProviderId: ServiceProviderID,
    ) {
        super();
    }
}
