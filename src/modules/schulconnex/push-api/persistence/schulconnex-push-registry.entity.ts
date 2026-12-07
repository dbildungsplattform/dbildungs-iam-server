import { Opt, Rel } from '@mikro-orm/core';
import { Check, Entity, ManyToOne, Property } from '@mikro-orm/decorators/legacy';
import { TimestampedEntity } from '../../../../persistence/timestamped.entity.js';
import { DEFAULT_MAX_CONCURRENT_REQUESTS } from '../domain/schulconnex-push-registry.js';
import { ServiceProviderEntity } from '../../../service-provider/repo/service-provider.entity.js';

@Entity({ tableName: 'schulconnex_push_registry' })
export class SchulconnexPushRegistryEntity extends TimestampedEntity {
    @ManyToOne({
        entity: () => ServiceProviderEntity,
        fieldName: 'service_provider_id',
        columnType: 'uuid',
        deleteRule: 'cascade',
        updateRule: 'cascade',
        ref: true,
        nullable: false,
    })
    public readonly serviceProvider!: Rel<ServiceProviderEntity>;

    @Property({ type: 'text', nullable: false })
    public baseUrl!: string;

    @Property({ type: 'integer', nullable: false, default: DEFAULT_MAX_CONCURRENT_REQUESTS })
    @Check({
        name: 'schulconnex_push_registry_max_concurrent_requests_check',
        expression: 'max_concurrent_requests > 0',
    })
    public maxConcurrentRequests!: number & Opt;
}
