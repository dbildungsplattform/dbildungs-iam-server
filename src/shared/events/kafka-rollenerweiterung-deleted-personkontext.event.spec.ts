import { faker } from '@faker-js/faker';
import { KafkaRollenerweiterungDeletedPersonkontextEvent } from './kafka-rollenerweiterung-deleted-personkontext.event.js';

describe('KafkaRollenerweiterungDeletedPersonkontextEvent', () => {
    it('should use the person id as kafka key', () => {
        const personId: string = faker.string.uuid();

        const event: KafkaRollenerweiterungDeletedPersonkontextEvent =
            new KafkaRollenerweiterungDeletedPersonkontextEvent(
                personId,
                faker.string.uuid(),
                faker.string.uuid(),
                faker.string.uuid(),
            );

        expect(event.kafkaKey).toBe(personId);
    });
});
