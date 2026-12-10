import { DataSource } from 'typeorm';

import { PageContext } from 'src/domains/inventory/page/page-contexts.entity';
import { Page } from 'src/domains/inventory/page/page.entity';
import { persist } from './persist';
import { nextSequence } from './sequence';

export function buildPage(overrides: Partial<Page> = {}): Partial<Page> {
  const n = nextSequence();
  return { url: `https://page.test/${n}`, urlHash: String(n), ...overrides };
}

export function createPage(dataSource: DataSource, overrides: Partial<Page> = {}): Promise<Page> {
  return persist(dataSource, Page, buildPage(overrides));
}

export async function createPageContext(
  dataSource: DataSource,
  link: { pageId: number; contextId: number },
): Promise<void> {
  await persist(dataSource, PageContext, link);
}
