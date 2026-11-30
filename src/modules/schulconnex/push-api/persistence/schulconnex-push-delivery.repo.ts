import { EntityManager } from '@mikro-orm/postgresql';
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { OrganisationID, PersonenkontextID, PersonID, RolleID } from '../../../../shared/types/aggregate-ids.types.js';
import { SchulconnexPushDelivery } from '../domain/schulconnex-push-delivery.js';
import { SchulconnexPushDeliveryEntity } from './schulconnex-push-delivery.entity.js';
import { SchulconnexPushRegistryEntity } from './schulconnex-push-registry.entity.js';

function mapEntityToDomain(entity: SchulconnexPushDeliveryEntity): SchulconnexPushDelivery {
    return {
        registryId: entity.registry.id,
        personId: entity.personId,
        personenkontextId: entity.personenkontextId,
        organisationId: entity.organisationId,
        rolleId: entity.rolleId,
        confirmed: entity.confirmed,
    };
}

@Injectable()
export class SchulconnexPushDeliveryRepo {
    public constructor(private readonly em: EntityManager) {}

    public async findByRegistryAndPerson(registryId: string, personId: PersonID): Promise<SchulconnexPushDelivery[]> {
        const entities: SchulconnexPushDeliveryEntity[] = await this.em.find(SchulconnexPushDeliveryEntity, {
            registry: registryId,
            personId,
        });

        return entities.map(mapEntityToDomain);
    }

    /** Records the Personenkontexte as pending, existing deliveries keep their state */
    public async addPending(deliveries: Omit<SchulconnexPushDelivery, 'confirmed'>[]): Promise<void> {
        if (deliveries.length === 0) {
            return;
        }

        const now: Date = new Date();

        await this.em
            .createQueryBuilder(SchulconnexPushDeliveryEntity)
            .insert(
                deliveries.map((delivery: Omit<SchulconnexPushDelivery, 'confirmed'>) => ({
                    id: randomUUID(),
                    createdAt: now,
                    updatedAt: now,
                    registry: this.em.getReference(SchulconnexPushRegistryEntity, delivery.registryId),
                    personId: delivery.personId,
                    personenkontextId: delivery.personenkontextId,
                    organisationId: delivery.organisationId,
                    rolleId: delivery.rolleId,
                    confirmed: false,
                })),
            )
            .onConflict(['registry', 'personenkontextId'])
            .ignore()
            .execute();
    }

    /**
     * Marks the delivery as confirmed. Re-creates it if it was removed in the meantime (e.g. by an overlapping
     * deletion), as the Personenkontext exists in the target system now and must stay tracked to be deleted later.
     */
    public async confirm(delivery: Omit<SchulconnexPushDelivery, 'confirmed'>): Promise<void> {
        const now: Date = new Date();

        await this.em
            .createQueryBuilder(SchulconnexPushDeliveryEntity)
            .insert({
                id: randomUUID(),
                createdAt: now,
                updatedAt: now,
                registry: this.em.getReference(SchulconnexPushRegistryEntity, delivery.registryId),
                personId: delivery.personId,
                personenkontextId: delivery.personenkontextId,
                organisationId: delivery.organisationId,
                rolleId: delivery.rolleId,
                confirmed: true,
            })
            .onConflict(['registry', 'personenkontextId'])
            .merge(['confirmed', 'updatedAt'])
            .execute();
    }

    /** For deliveries whose Personenkontexte were deleted from the target system, but which are still needed */
    public async markPending(registryId: string, personenkontextIds: PersonenkontextID[]): Promise<void> {
        await this.em.nativeUpdate(
            SchulconnexPushDeliveryEntity,
            { registry: registryId, personenkontextId: { $in: personenkontextIds } },
            { confirmed: false, updatedAt: new Date() },
        );
    }

    public async remove(registryId: string, personenkontextIds: PersonenkontextID[]): Promise<void> {
        if (personenkontextIds.length === 0) {
            return;
        }

        await this.em.nativeDelete(SchulconnexPushDeliveryEntity, {
            registry: registryId,
            personenkontextId: { $in: personenkontextIds },
        });
    }

    /**
     * Person IDs with deliveries to one of the registries for the rolle at the organisation or at any organisation
     * below it (administriert_von), i.e. the deliveries a Rollenerweiterung at this organisation may have caused.
     * Keyset pagination over person IDs; pass the last returned ID as afterPersonId to get the next batch.
     */
    public async findPersonIdsWithRolleInOrganisationTree(
        registryIds: string[],
        organisationId: OrganisationID,
        rolleId: RolleID,
        count: number,
        afterPersonId?: PersonID,
    ): Promise<PersonID[]> {
        if (registryIds.length === 0) {
            return [];
        }

        const cursorClause: string = afterPersonId ? 'AND d.person_id > ?' : '';
        const query: string = `
            WITH RECURSIVE tree AS (
                SELECT o.id FROM public.organisation o WHERE o.id = ?
                UNION
                SELECT c.id FROM public.organisation c INNER JOIN tree t ON c.administriert_von = t.id
            )
            SELECT DISTINCT d.person_id AS person_id
            FROM public.schulconnex_push_delivery d
            WHERE d.registry_id IN (${registryIds.map(() => '?').join(', ')})
                AND d.rolle_id = ?
                AND d.organisation_id IN (SELECT id FROM tree)
                ${cursorClause}
            ORDER BY d.person_id
            LIMIT ?
        `;

        const params: (string | number)[] = [
            organisationId,
            ...registryIds,
            rolleId,
            ...(afterPersonId ? [afterPersonId] : []),
            count,
        ];

        const rows: { person_id: PersonID }[] = await this.em.execute(query, params);

        return rows.map((row: { person_id: PersonID }) => row.person_id);
    }
}
