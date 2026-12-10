import { DataSource } from 'typeorm';

/** Raw reads for assertions, as stored in the database (snake_case columns). */
export async function findWebsiteRow(
  dataSource: DataSource,
  id: number,
): Promise<Record<string, unknown> | undefined> {
  return (await dataSource.query('SELECT * FROM websites WHERE id = $1', [id]))[0];
}

export async function findPageRow(
  dataSource: DataSource,
  id: number,
): Promise<Record<string, unknown> | undefined> {
  return (await dataSource.query('SELECT * FROM pages WHERE id = $1', [id]))[0];
}

export async function findWebsiteContextIds(
  dataSource: DataSource,
  websiteId: number,
): Promise<number[]> {
  const rows: { context_id: number }[] = await dataSource.query(
    'SELECT context_id FROM website_contexts WHERE website_id = $1 ORDER BY context_id',
    [websiteId],
  );
  return rows.map((r) => r.context_id);
}

export async function findPageContextIds(
  dataSource: DataSource,
  pageId: number,
): Promise<number[]> {
  const rows: { context_id: number }[] = await dataSource.query(
    'SELECT context_id FROM page_contexts WHERE page_id = $1 ORDER BY context_id',
    [pageId],
  );
  return rows.map((r) => r.context_id);
}

export function findPagesOfWebsite(
  dataSource: DataSource,
  websiteId: number,
): Promise<{ id: number; url: string }[]> {
  return dataSource.query('SELECT id, url FROM pages WHERE website_id = $1 ORDER BY url', [
    websiteId,
  ]);
}
