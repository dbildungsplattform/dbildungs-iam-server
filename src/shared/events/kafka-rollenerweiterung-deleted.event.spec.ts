import { DoFactory } from '../../../test/utils/do-factory.js';
import { type Organisation } from '../../modules/organisation/domain/organisation.js';
import { type Rolle } from '../../modules/rolle/domain/rolle.js';
import { type ServiceProvider } from '../../modules/service-provider/domain/service-provider.js';
import { KafkaRollenerweiterungDeletedEvent } from './kafka-rollenerweiterung-deleted.event.js';
import {
    createRollenerweiterungDeletedEventParts,
    ROLLENERWEITERUNG_DELETED_EVENT_MAX_AFFECTED_PERSONS,
    RollenerweiterungDeletedEvent,
    type RollenerweiterungAffectedPerson,
} from './rollenerweiterung-deleted.event.js';

describe('KafkaRollenerweiterungDeletedEvent', () => {
    it('should correctly initialize and implement KafkaEvent', () => {
        const orga: Organisation<true> = DoFactory.createOrganisation(true);
        const rolle: Rolle<true> = DoFactory.createRolle(true);
        const serviceProvider: ServiceProvider<true> = DoFactory.createServiceProvider(true);

        const event: KafkaRollenerweiterungDeletedEvent = new KafkaRollenerweiterungDeletedEvent(
            orga.id,
            rolle.id,
            serviceProvider.id,
        );

        expect(event).toBeInstanceOf(KafkaRollenerweiterungDeletedEvent);
        expect(event.kafkaKey).toBe(rolle.id);
    });
});

describe('createRollenerweiterungDeletedEventParts', () => {
    function create(
        chunk: RollenerweiterungAffectedPerson[],
        part: number,
        parts: number,
    ): RollenerweiterungDeletedEvent {
        return new RollenerweiterungDeletedEvent('orga', 'rolle', 'sp', chunk, part, parts);
    }

    it('should create one part without affected persons', () => {
        const result: RollenerweiterungDeletedEvent[] = createRollenerweiterungDeletedEventParts([], create);

        expect(result).toHaveLength(1);
        expect(result[0]).toEqual(expect.objectContaining({ affected: [], part: 1, parts: 1 }));
    });

    it('should split the affected persons into parts of the maximum size', () => {
        const affected: RollenerweiterungAffectedPerson[] = Array.from(
            { length: 2 * ROLLENERWEITERUNG_DELETED_EVENT_MAX_AFFECTED_PERSONS + 1 },
            (_: unknown, i: number) => ({ personId: `person-${i}`, personenkontextIds: [`kontext-${i}`] }),
        );

        const result: RollenerweiterungDeletedEvent[] = createRollenerweiterungDeletedEventParts(affected, create);

        expect(result.map((event: RollenerweiterungDeletedEvent) => [event.part, event.parts])).toEqual([
            [1, 3],
            [2, 3],
            [3, 3],
        ]);
        expect(result.flatMap((event: RollenerweiterungDeletedEvent) => event.affected)).toEqual(affected);
        expect(result[2]!.affected).toHaveLength(1);
    });
});
