import { type KafkaEvent } from './kafka-event.js';
import { RollenerweiterungDeletedPersonkontextEvent } from './rollenerweiterung-deleted-personkontext.event.js';

export class KafkaRollenerweiterungDeletedPersonkontextEvent
    extends RollenerweiterungDeletedPersonkontextEvent
    implements KafkaEvent
{
    public get kafkaKey(): string {
        return this.personId;
    }
}
