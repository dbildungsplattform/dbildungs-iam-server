import { type KafkaEvent } from './kafka-event.js';
import { RollenerweiterungCreatedPersonkontextEvent } from './rollenerweiterung-created-personkontext.event.js';

export class KafkaRollenerweiterungCreatedPersonkontextEvent
    extends RollenerweiterungCreatedPersonkontextEvent
    implements KafkaEvent
{
    public get kafkaKey(): string {
        return this.personId;
    }
}
