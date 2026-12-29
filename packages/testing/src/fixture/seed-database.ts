import type { Db } from '@aibos/db';
import type { AuthDb } from '@aibos/db/bootstrap';
import { createDbSink, DB_SINK_ENTITIES, SEED_REMEDY, SeedRefusedError } from './db-sink.ts';
import { buildTwoTenantFixture } from './generator.ts';
import type { TwoTenantFixture } from './model.ts';
import { seedFixture } from './seed.ts';

/**
 * Seeds the two fixture tenants into a database with no person in it. It is several transactions:
 * after a failure the database is partly seeded, and this refuses it from then on.
 *
 * Not detected: a database that holds only tenants without any person, under other ids and slugs.
 * No application role can see the tenants of others, and seeding uses no other role.
 *
 * @throws SeedRefusedError where the database holds a person, or a fixture tenant's id or slug
 */
export async function seedDatabase(gates: { db: Db; authDb: AuthDb }): Promise<TwoTenantFixture> {
  // Before anyone is named, app_auth reads every person.
  const someone = await gates.authDb.withAuthTx((tx) =>
    tx
      .$extendTables<{ 'app.app_user': { id: string } }>()
      .selectFrom('app.app_user')
      .select('id')
      .limit(1)
      .executeTakeFirst(),
  );
  if (someone) {
    throw new SeedRefusedError(
      `The database holds a person already: it is seeded, partly seeded or in use. ${SEED_REMEDY}`,
    );
  }
  const fixture = buildTwoTenantFixture();
  await seedFixture(fixture, createDbSink(gates), DB_SINK_ENTITIES);
  return fixture;
}
