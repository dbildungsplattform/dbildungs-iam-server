// schulconnex-push.dto.ts

import { type OrganisationsTyp } from '../../../../organisation/domain/organisation.enums.js';
import { type PersonEmailResponse } from '../../../../person/api/person-email-response.js';
import { type UserLock } from '../../../../keycloak-administration/domain/user-lock.js';
import { type RollenArt } from '../../../../rolle/domain/rolle.enums.js';
import {
    type OrganisationID,
    type PersonenkontextID,
    type PersonID,
    type RolleID,
} from '../../../../../shared/types/index.js';

export type SchulconnexPushPersonDto = {
    id: PersonID;
    vorname: string;
    familienname: string;
};

export type SchulconnexPushPersonenkontextDto = {
    id: PersonenkontextID;
    personId: PersonID;

    rolleId: RolleID;
    rolle: RollenArt;

    organisation: {
        id: OrganisationID;
        kennung?: string;
        name?: string;
        typ?: OrganisationsTyp;
    };

    userLocks: UserLock[];
    email: Option<PersonEmailResponse>;
};
