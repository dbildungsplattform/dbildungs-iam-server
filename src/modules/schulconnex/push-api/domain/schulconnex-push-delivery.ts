import {
    type OrganisationID,
    type PersonenkontextID,
    type PersonID,
    type RolleID,
} from '../../../../shared/types/aggregate-ids.types.js';

/**
 * A Personenkontext that may exist in the target system of a push registry.
 * Recorded before it is pushed and confirmed after the push succeeded, so failed or timed out pushes are still
 * known when the Personenkontext has to be deleted from the target system.
 */
export type SchulconnexPushDelivery = {
    registryId: string;
    personId: PersonID;
    personenkontextId: PersonenkontextID;
    organisationId: OrganisationID;
    rolleId: RolleID;
    confirmed: boolean;
};
