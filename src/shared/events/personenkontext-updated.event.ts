import { type PersonenkontextID, type ServiceProviderID } from '../types/index.js';
import { BaseEvent } from './base-event.js';

import { type Organisation } from '../../modules/organisation/domain/organisation.js';
import { type Person } from '../../modules/person/domain/person.js';
import { type Personenkontext } from '../../modules/personenkontext/domain/personenkontext.js';
import { type Rolle } from '../../modules/rolle/domain/rolle.js';
import { type ServiceProvider } from '../../modules/service-provider/domain/service-provider.js';
import {
    type PersonenkontextEventKontextData,
    type PersonenkontextEventPersonData,
} from './personenkontext-event.types.js';

export type PersonenkontextUpdatedPersonData = PersonenkontextEventPersonData;

export type PersonenkontextUpdatedData = PersonenkontextEventKontextData;

function mapPersonToData(person: Person<true>, email?: string): PersonenkontextUpdatedPersonData {
    return {
        id: person.id,
        vorname: person.vorname,
        familienname: person.familienname,
        username: person.username,
        keycloakUserId: person.keycloakUserId,
        email: email,
    };
}

/** Service providers granted by Rollenerweiterungen, per Personenkontext */
export type RollenerweiterungServiceProviderIds = Map<PersonenkontextID, ServiceProviderID[]>;

function mapPersonenkontextAndRolleAggregateToData(
    rollenerweiterungServiceProviderIds: RollenerweiterungServiceProviderIds,
): (kontext: [Personenkontext<true>, Organisation<true>, Rolle<true>]) => PersonenkontextEventKontextData {
    return ([pk, orga, rolle]: [Personenkontext<true>, Organisation<true>, Rolle<true>]) => ({
        id: pk.id,
        rolleId: pk.rolleId,
        rolle: rolle.rollenart,
        orgaId: pk.organisationId,
        parentOrgaId: orga.administriertVon,
        orgaTyp: orga.typ,
        orgaKennung: orga.kennung,
        isItslearningOrga: orga.itslearningEnabled,
        serviceProviderExternalSystems: rolle.serviceProviderData.map((sp: ServiceProvider<true>) => sp.externalSystem),
        serviceProviderIds: [
            ...new Set([...rolle.serviceProviderIds, ...(rollenerweiterungServiceProviderIds.get(pk.id) ?? [])]),
        ],
    });
}

export class PersonenkontextUpdatedEvent extends BaseEvent {
    public constructor(
        public readonly person: PersonenkontextEventPersonData,
        public readonly newKontexte: PersonenkontextEventKontextData[],
        public readonly removedKontexte: PersonenkontextEventKontextData[],
        /**
         * Property @currentKontexte contains all Personenkontexte for a person at the time of event-creation,
         * inclusive the Personenkontexte which shall be created, exclusive the Personenkontexte which shall be removed.
         * Therefore, instances of this event-type can be interpreted as the most recent versions of Personenkontexte for a person.
         */
        public readonly currentKontexte: PersonenkontextEventKontextData[],
    ) {
        super();
    }

    public static fromPersonenkontexte(
        person: Person<true>,
        newKontexte: [Personenkontext<true>, Organisation<true>, Rolle<true>][],
        removedKontexte: [Personenkontext<true>, Organisation<true>, Rolle<true>][],
        currentKontexte: [Personenkontext<true>, Organisation<true>, Rolle<true>][],
        email?: string,
        rollenerweiterungServiceProviderIds: RollenerweiterungServiceProviderIds = new Map(),
    ): PersonenkontextUpdatedEvent {
        const mapKontext: (
            kontext: [Personenkontext<true>, Organisation<true>, Rolle<true>],
        ) => PersonenkontextEventKontextData = mapPersonenkontextAndRolleAggregateToData(
            rollenerweiterungServiceProviderIds,
        );

        return new PersonenkontextUpdatedEvent(
            mapPersonToData(person, email),
            newKontexte.map(mapKontext),
            removedKontexte.map(mapKontext),
            currentKontexte.map(mapKontext),
        );
    }
}
