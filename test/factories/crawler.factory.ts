import { DataSource } from 'typeorm';

import { CrawlerPage } from 'src/domains/audit-engine/discovery/crawler-page/crawler-page.entity';
import { CrawlerContext } from 'src/domains/audit-engine/discovery/crawler-website/entities/contexts-crawler.entity';
import { CrawlerWebsite } from 'src/domains/audit-engine/discovery/crawler-website/entities/crawler-website.entity';
import { persist } from './persist';
import { nextSequence } from './sequence';

export function buildCrawlerWebsite(
  overrides: Partial<CrawlerWebsite> = {},
): Partial<CrawlerWebsite> {
  return { baseUrl: `https://crawl-${nextSequence()}.test`, ...overrides };
}

export function createCrawlerWebsite(
  dataSource: DataSource,
  overrides: Partial<CrawlerWebsite> = {},
): Promise<CrawlerWebsite> {
  return persist(dataSource, CrawlerWebsite, buildCrawlerWebsite(overrides));
}

export async function createCrawlerContext(
  dataSource: DataSource,
  link: { crawlerId: number; contextId: number },
): Promise<void> {
  await persist(dataSource, CrawlerContext, link);
}

export function buildCrawlerPage(overrides: Partial<CrawlerPage> = {}): Partial<CrawlerPage> {
  const n = nextSequence();
  return { url: `https://crawl.test/${n}`, urlHash: String(n), ...overrides };
}

export function createCrawlerPage(
  dataSource: DataSource,
  overrides: Partial<CrawlerPage> = {},
): Promise<CrawlerPage> {
  return persist(dataSource, CrawlerPage, buildCrawlerPage(overrides));
}
