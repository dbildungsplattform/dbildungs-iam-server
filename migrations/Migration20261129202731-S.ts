import { Migration } from '@mikro-orm/migrations';

export class Migration20261129202731 extends Migration {

  override up(): void | Promise<void> {
    this.addSql(`create table "schulconnex_push_delivery" ("id" uuid not null, "created_at" timestamptz not null, "updated_at" timestamptz not null, "registry_id" uuid not null, "person_id" uuid not null, "personenkontext_id" uuid not null, "organisation_id" uuid not null, "rolle_id" uuid not null, "confirmed" boolean not null default false, primary key ("id"));`);
    this.addSql(`create index "schulconnex_push_delivery_registry_id_rolle_id_index" on "schulconnex_push_delivery" ("registry_id", "rolle_id");`);
    this.addSql(`create index "schulconnex_push_delivery_registry_id_person_id_index" on "schulconnex_push_delivery" ("registry_id", "person_id");`);
    this.addSql(`alter table "schulconnex_push_delivery" add constraint "schulconnex_push_delivery_registry_id_personenkontext_id_unique" unique ("registry_id", "personenkontext_id");`);

    this.addSql(`alter table "schulconnex_push_delivery" add constraint "schulconnex_push_delivery_registry_id_foreign" foreign key ("registry_id") references "schulconnex_push_registry" ("id") on update cascade on delete cascade;`);
  }

  override down(): void | Promise<void> {
    this.addSql(`drop table if exists "schulconnex_push_delivery" cascade;`);
  }

}
