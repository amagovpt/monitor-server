import { DataSource } from 'typeorm';

import { TagWebsite } from 'src/domains/allocations/relations/tag-websites/tag-website.entity';
import { Tag } from 'src/domains/inventory/tag/tag.entity';
import { persist } from './persist';
import { nextSequence } from './sequence';

export function buildTag(overrides: Partial<Tag> = {}): Partial<Tag> {
  return { name: `Tag ${nextSequence()}`, ...overrides };
}

export function createTag(dataSource: DataSource, overrides: Partial<Tag> = {}): Promise<Tag> {
  return persist(dataSource, Tag, buildTag(overrides));
}

export async function createTagWebsite(
  dataSource: DataSource,
  link: { tagId: number; websiteId: number },
): Promise<void> {
  await persist(dataSource, TagWebsite, link);
}
