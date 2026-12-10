import { DataSource } from 'typeorm';

import { Directory } from 'src/domains/inventory/directory/directory.entity';
import { persist, persistRelation } from './persist';
import { nextSequence } from './sequence';

export function buildDirectory(overrides: Partial<Directory> = {}): Partial<Directory> {
  return { name: `Directory ${nextSequence()}`, ...overrides };
}

export function createDirectory(
  dataSource: DataSource,
  overrides: Partial<Directory> = {},
): Promise<Directory> {
  return persist(dataSource, Directory, buildDirectory(overrides));
}

export function createDirectoryTags(
  dataSource: DataSource,
  directoryId: number,
  tagIds: number[],
): Promise<void> {
  return persistRelation(dataSource, Directory, 'tags', directoryId, tagIds);
}
