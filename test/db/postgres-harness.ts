import * as fs from 'fs';
import * as path from 'path';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { DataSource } from 'typeorm';

import { Context } from 'src/domains/inventory/context/context.entity';
import { ContextEnum, ContextMap } from 'src/domains/inventory/context/context.enum';

const root = path.resolve(__dirname, '../..');

/**
 * Postgres container with the schema of every entity, the views and the contexts.
 * Call it inside a `describe`: it registers the jest hooks.
 * `dataSource` only exists after `beforeAll`. Don't destructure it.
 */
export function setupPostgres() {
  let container: StartedPostgreSqlContainer;
  let dataSource: DataSource;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();

    // Every entity is mapped because relations require it; rows are only created on demand
    dataSource = new DataSource({
      type: 'postgres',
      host: container.getHost(),
      port: container.getPort(),
      username: container.getUsername(),
      password: container.getPassword(),
      database: container.getDatabase(),
      entities: [path.join(root, 'src/**/*.entity{.ts,.js}')],
      synchronize: true,
    });
    await dataSource.initialize();
    for (const script of [
      'postgres/views/v_directory_websites.sql',
      'postgres/indexes/case_insensitive_unique.sql',
    ]) {
      await dataSource.query(fs.readFileSync(path.join(root, script), 'utf8'));
    }
    await dataSource
      .getRepository(Context)
      .insert(
        Object.values(ContextEnum).map((code) => ({ id: ContextMap[code], code, name: code })),
      );
  }, 120_000);

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
    await container?.stop();
  });

  return {
    get dataSource() {
      return dataSource;
    },
  };
}
