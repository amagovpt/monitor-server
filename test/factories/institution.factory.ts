import { DataSource } from 'typeorm';

import { Institution } from 'src/domains/inventory/institution/institution.entity';
import { persist } from './persist';
import { nextSequence } from './sequence';

export function buildInstitution(overrides: Partial<Institution> = {}): Partial<Institution> {
  const n = nextSequence();
  return { shortName: `INST-${n}`, longName: `Institution ${n}`, ...overrides };
}

export function createInstitution(
  dataSource: DataSource,
  overrides: Partial<Institution> = {},
): Promise<Institution> {
  return persist(dataSource, Institution, buildInstitution(overrides));
}
