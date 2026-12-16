import { DoFactory } from '../../../test/utils/index.js';
import { type Organisation } from '../../modules/organisation/domain/organisation.js';
import { type Person } from '../../modules/person/domain/person.js';
import { type Personenkontext } from '../../modules/personenkontext/domain/personenkontext.js';
import { type Rolle } from '../../modules/rolle/domain/rolle.js';
import { type RollenerweiterungIds } from '../../modules/rolle/repo/internal-rollenerweiterung.repo.js';
import { KafkaPersonenkontextUpdatedEvent } from './kafka-personenkontext-updated.event.js';
import { PersonenkontextUpdatedEvent } from './personenkontext-updated.event.js';

describe('PersonenkontextUpdatedEvent', () => {
    let person: Person<true>;
    let organisation: Organisation<true>;
    let rolle: Rolle<true>;
    let personenkontext: Personenkontext<true>;
    let kontext: [Personenkontext<true>, Organisation<true>, Rolle<true>];

    beforeEach(() => {
        person = DoFactory.createPerson(true);
        organisation = DoFactory.createOrganisation(true);
        rolle = DoFactory.createRolle(true, { serviceProviderIds: ['direct-sp'] });
        personenkontext = DoFactory.createPersonenkontext(true, {
            personId: person.id,
            organisationId: organisation.id,
            rolleId: rolle.id,
        });
        kontext = [personenkontext, organisation, rolle];
    });

    describe('fromPersonenkontexte', () => {
        it('should only contain the ServiceProviders of the rolle without Rollenerweiterungen', () => {
            const event: PersonenkontextUpdatedEvent = PersonenkontextUpdatedEvent.fromPersonenkontexte(
                person,
                [kontext],
                [],
                [kontext],
            );

            expect(event.newKontexte[0]?.serviceProviderIds).toEqual(['direct-sp']);
        });

        it('should add unique ServiceProviders of Rollenerweiterungen matching organisation and rolle of each kontext', () => {
            const rollenerweiterungen: RollenerweiterungIds[] = [
                { organisationId: organisation.id, rolleId: rolle.id, serviceProviderId: 'direct-sp' },
                { organisationId: organisation.id, rolleId: rolle.id, serviceProviderId: 'erweitert-sp' },
                { organisationId: 'other-orga', rolleId: rolle.id, serviceProviderId: 'other-orga-sp' },
                { organisationId: organisation.id, rolleId: 'other-rolle', serviceProviderId: 'other-rolle-sp' },
            ];

            const event: PersonenkontextUpdatedEvent = PersonenkontextUpdatedEvent.fromPersonenkontexte(
                person,
                [],
                [kontext],
                [kontext],
                undefined,
                rollenerweiterungen,
            );

            expect(event.removedKontexte[0]?.serviceProviderIds).toEqual(['direct-sp', 'erweitert-sp']);
            expect(event.currentKontexte[0]?.serviceProviderIds).toEqual(['direct-sp', 'erweitert-sp']);
        });

        it('should pass Rollenerweiterungen through for the Kafka event', () => {
            const event: KafkaPersonenkontextUpdatedEvent = KafkaPersonenkontextUpdatedEvent.fromPersonenkontexte(
                person,
                [kontext],
                [],
                [kontext],
                undefined,
                [{ organisationId: organisation.id, rolleId: rolle.id, serviceProviderId: 'erweitert-sp' }],
            );

            expect(event.newKontexte[0]?.serviceProviderIds).toEqual(['direct-sp', 'erweitert-sp']);
        });
    });
});
