import { Migration } from '@mikro-orm/migrations';

/**
 * Records the Personenkontexte that may already have been pushed before deliveries were tracked: every non-Klasse
 * Personenkontext that grants a registry's service provider, directly or through a Rollenerweiterung at its
 * organisation or above. They are recorded as pending, so they are pushed again on the person's next event and can
 * be deleted from the target system once they lose access.
 */
export class Migration20261129202800 extends Migration {
    public override up(): void {
        this.addSql(`
            WITH RECURSIVE
                expanded_rollenerweiterung AS (
                    SELECT re.rolle_id, re.organisation_id, re.service_provider_id
                    FROM rollenerweiterung re
                    UNION
                    SELECT exp.rolle_id, o.id, exp.service_provider_id
                    FROM expanded_rollenerweiterung exp
                        INNER JOIN organisation o ON o.administriert_von = exp.organisation_id
                ),
                granted AS (
                    SELECT pk.id AS personenkontext_id, rsp.service_provider_id
                    FROM personenkontext pk
                        INNER JOIN rolle_service_provider rsp ON rsp.rolle_id = pk.rolle_id
                    UNION
                    SELECT pk.id AS personenkontext_id, ere.service_provider_id
                    FROM personenkontext pk
                        INNER JOIN expanded_rollenerweiterung ere
                            ON ere.organisation_id = pk.organisation_id AND ere.rolle_id = pk.rolle_id
                )
            INSERT INTO schulconnex_push_delivery
                (id, created_at, updated_at, registry_id, person_id, personenkontext_id, organisation_id, rolle_id, confirmed)
            SELECT gen_random_uuid(), now(), now(), r.id, pk.person_id, pk.id, pk.organisation_id, pk.rolle_id, false
            FROM granted g
                INNER JOIN personenkontext pk ON pk.id = g.personenkontext_id
                INNER JOIN organisation o ON o.id = pk.organisation_id
                INNER JOIN schulconnex_push_registry r ON r.service_provider_id = g.service_provider_id
            WHERE o.typ IS DISTINCT FROM 'KLASSE'
            ON CONFLICT (registry_id, personenkontext_id) DO NOTHING;
        `);
    }

    public override down(): void {
        // Intentionally empty: backfilled and newly recorded deliveries cannot be told apart, and reverting the
        // structural migration drops the table anyway. Not overriding down() would make this migration irreversible.
    }
}
