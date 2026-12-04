import { DataSource, EntityTarget, ObjectLiteral } from 'typeorm';

import { createSchemaSeeder } from 'src/domains/audit-engine/evaluation/evaluation.seeder';

/** The only place where factories write to the database. */

// One seeder per DataSource, so that the values it generates never repeat in unique columns
const seeders = new WeakMap<DataSource, ReturnType<typeof createSchemaSeeder>>();

/** Saves a row. Missing required columns and parent rows are filled by the seeder. */
export function persist<T extends ObjectLiteral>(
  dataSource: DataSource,
  entity: new () => T,
  data: Partial<T>,
): Promise<T> {
  let seeder = seeders.get(dataSource);
  if (!seeder) {
    seeder = createSchemaSeeder(() => dataSource);
    seeders.set(dataSource, seeder);
  }
  return seeder.make(entity, data);
}

/** Fills a many-to-many relation, for join tables that have no entity. */
export async function persistRelation(
  dataSource: DataSource,
  entity: EntityTarget<ObjectLiteral>,
  relation: string,
  ownerId: number,
  relatedIds: number[],
): Promise<void> {
  if (relatedIds.length === 0) return;
  await dataSource.createQueryBuilder().relation(entity, relation).of(ownerId).add(relatedIds);
}
