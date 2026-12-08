import { Migration } from '@mikro-orm/migrations';

export class Migration20261207104423 extends Migration {

  override up(): void | Promise<void> {
    this.addSql(`alter table "schulconnex_push_registry" add "max_concurrent_requests" int not null default 10;`);
    this.addSql(`alter table "schulconnex_push_registry" add constraint "schulconnex_push_registry_max_concurrent_requests_check" check (max_concurrent_requests > 0);`);

    // Advances updated_at on every update, also for manual SQL updates of max_concurrent_requests:
    // the push client only applies a changed limit from a registry with a newer updated_at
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

  override down(): void | Promise<void> {
    this.addSql(`DROP TRIGGER IF EXISTS schulconnex_push_registry_set_updated_at ON schulconnex_push_registry;`);
    this.addSql(`DROP FUNCTION IF EXISTS schulconnex_push_registry_set_updated_at();`);

    this.addSql(`alter table "schulconnex_push_registry" drop constraint "schulconnex_push_registry_max_concurrent_requests_check";`);
    this.addSql(`alter table "schulconnex_push_registry" drop column "max_concurrent_requests";`);
  }

}
