import { faker } from '@faker-js/faker';
import { KafkaRollenerweiterungCreatedPersonkontextEvent } from './kafka-rollenerweiterung-created-personkontext.event.js';

describe('KafkaRollenerweiterungCreatedPersonkontextEvent', () => {
    it('should use the person id as kafka key', () => {
        const personId: string = faker.string.uuid();

        const event: KafkaRollenerweiterungCreatedPersonkontextEvent =
            new KafkaRollenerweiterungCreatedPersonkontextEvent(
                personId,
                faker.string.uuid(),
                faker.string.uuid(),
                faker.string.uuid(),
            );

        expect(event.kafkaKey).toBe(personId);
    });
});
