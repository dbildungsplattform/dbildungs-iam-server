import { Migration } from '@mikro-orm/migrations';

export class Migration20261207104423 extends Migration {

  override up(): void | Promise<void> {
    this.addSql(`alter table "schulconnex_push_registry" add "max_concurrent_requests" int not null default 10;`);
    this.addSql(`alter table "schulconnex_push_registry" add constraint "schulconnex_push_registry_max_concurrent_requests_check" check (max_concurrent_requests > 0);`);
  }

  override down(): void | Promise<void> {
    this.addSql(`alter table "schulconnex_push_registry" drop constraint "schulconnex_push_registry_max_concurrent_requests_check";`);
    this.addSql(`alter table "schulconnex_push_registry" drop column "max_concurrent_requests";`);
  }

}
