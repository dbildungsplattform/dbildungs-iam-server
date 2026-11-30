import { Opt, Rel } from '@mikro-orm/core';
import { Entity, Index, ManyToOne, Property, Unique } from '@mikro-orm/decorators/legacy';
import { TimestampedEntity } from '../../../../persistence/timestamped.entity.js';
import { SchulconnexPushRegistryEntity } from './schulconnex-push-registry.entity.js';

/**
 * Person, Personenkontext, Organisation and Rolle are deliberately no foreign keys: the delivery must outlive them,
 * so the Personenkontext can still be deleted from the target system after it was deleted in the database.
 */
@Entity({ tableName: 'schulconnex_push_delivery' })
@Unique({ properties: ['registry', 'personenkontextId'] })
@Index({ properties: ['registry', 'personId'] })
@Index({ properties: ['registry', 'rolleId'] })
export class SchulconnexPushDeliveryEntity extends TimestampedEntity {
    @ManyToOne({
        entity: () => SchulconnexPushRegistryEntity,
        fieldName: 'registry_id',
        columnType: 'uuid',
        deleteRule: 'cascade',
        updateRule: 'cascade',
        ref: true,
        nullable: false,
    })
    public readonly registry!: Rel<SchulconnexPushRegistryEntity>;

    @Property({ columnType: 'uuid', nullable: false })
    public readonly personId!: string;

    @Property({ columnType: 'uuid', nullable: false })
    public readonly personenkontextId!: string;

    @Property({ columnType: 'uuid', nullable: false })
    public readonly organisationId!: string;

    @Property({ columnType: 'uuid', nullable: false })
    public readonly rolleId!: string;

    @Property({ type: 'boolean', nullable: false, default: false })
    public confirmed!: boolean & Opt;
}
