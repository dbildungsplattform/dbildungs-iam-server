import { Migration } from '@mikro-orm/migrations';

/**
 * Advances updated_at on every update of a push registry, also for manual SQL updates (e.g. of
 * max_concurrent_requests). The push client only applies a changed limit from a registry with a newer updated_at.
 */
export class Migration20261208064500 extends Migration {
    public override up(): void {
        this.addSql(`
            CREATE OR REPLACE FUNCTION schulconnex_push_registry_set_updated_at() RETURNS trigger AS $$
            BEGIN
                NEW.updated_at = now();
                RETURN NEW;
            END;
            $$ LANGUAGE plpgsql;
        `);
        this.addSql(`
            CREATE TRIGGER schulconnex_push_registry_set_updated_at
            BEFORE UPDATE ON schulconnex_push_registry
            FOR EACH ROW EXECUTE FUNCTION schulconnex_push_registry_set_updated_at();
        `);
    }

    public override down(): void {
        this.addSql(`DROP TRIGGER IF EXISTS schulconnex_push_registry_set_updated_at ON schulconnex_push_registry;`);
        this.addSql(`DROP FUNCTION IF EXISTS schulconnex_push_registry_set_updated_at();`);
    }
}
