import { type KafkaEvent } from './kafka-event.js';
import { SchulconnexPushPersonReconciliationRequestedEvent } from './schulconnex-push-person-reconciliation-requested.event.js';

export class KafkaSchulconnexPushPersonReconciliationRequestedEvent
    extends SchulconnexPushPersonReconciliationRequestedEvent
    implements KafkaEvent
{
    /** Same key as all other person events, so all events of a person are consumed sequentially across pods */
    public get kafkaKey(): string {
        return this.personId;
    }
}
