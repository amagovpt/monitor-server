import { DataSource } from 'typeorm';

import { UserWebsite } from 'src/domains/allocations/relations/user-websites/user-websites.entity';
import { ContextEnum, ContextMap } from 'src/domains/inventory/context/context.enum';
import { Website } from 'src/domains/inventory/website/website.entity';
import { persist, persistRelation } from './persist';
import { nextSequence } from './sequence';

export const AMS = ContextMap[ContextEnum.AMS];
export const MONITOR = ContextMap[ContextEnum.MONITOR];
export const OBSERVATORY = ContextMap[ContextEnum.OBSERVATORY];

export type WebsiteData = Partial<
  Pick<Website, 'title' | 'baseUrl' | 'institutionId' | 'deletedAt'>
> & { contexts?: number[] };

export function buildWebsite(overrides: WebsiteData = {}) {
  const n = nextSequence();
  return {
    title: `Website ${n}`,
    baseUrl: `https://site-${n}.test`,
    contexts: [MONITOR],
    ...overrides,
  };
}

export async function createWebsite(
  dataSource: DataSource,
  overrides: WebsiteData = {},
): Promise<Website> {
  const { contexts, ...columns } = buildWebsite(overrides);
  const website = await persist(dataSource, Website, columns);
  await persistRelation(dataSource, Website, 'contexts', website.id, contexts);
  return website;
}

export async function createUserWebsite(
  dataSource: DataSource,
  link: { userId: number; websiteId: number },
): Promise<void> {
  await persist(dataSource, UserWebsite, link);
}

/** Scenario: a website with history, removed through the given domain action. */
export async function createSoftDeletedWebsite(actions: {
  createWebsite: () => Promise<Website>;
  createEvaluatedPage: (websiteId: number) => Promise<unknown>;
  deleteWebsites: (ids: number[]) => Promise<void>;
}): Promise<Website> {
  const website = await actions.createWebsite();
  await actions.createEvaluatedPage(website.id);
  await actions.deleteWebsites([website.id]);
  return website;
}
