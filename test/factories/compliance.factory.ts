import { DataSource } from 'typeorm';

import { AccessibilityStatement } from 'src/domains/compliance/accessibility-statement/entities/accessibility-statement.entity';
import { WebsiteDeclaration } from 'src/domains/compliance/declaration/declaration.entity';
import { WebsiteStamp } from 'src/domains/compliance/stamp/stamp.entity';
import { persist } from './persist';
import { nextSequence } from './sequence';

/** `state` is left to the seeder, which picks the first value of the enum. */
export function buildAccessibilityStatement(
  overrides: Partial<AccessibilityStatement> = {},
): Partial<AccessibilityStatement> {
  const n = nextSequence();
  return {
    conformance: 'conformant',
    evidence: `Evidence ${n}`,
    seal: 'gold',
    hash: `hash-${n}`,
    ...overrides,
  };
}

export function createAccessibilityStatement(
  dataSource: DataSource,
  overrides: Partial<AccessibilityStatement> = {},
): Promise<AccessibilityStatement> {
  return persist(dataSource, AccessibilityStatement, buildAccessibilityStatement(overrides));
}

export function buildDeclaration(
  overrides: Partial<WebsiteDeclaration> = {},
): Partial<WebsiteDeclaration> {
  return { declarationDate: new Date('2025-01-01T00:00:00Z'), ...overrides };
}

export function createDeclaration(
  dataSource: DataSource,
  overrides: Partial<WebsiteDeclaration> = {},
): Promise<WebsiteDeclaration> {
  return persist(dataSource, WebsiteDeclaration, buildDeclaration(overrides));
}

export function buildStamp(overrides: Partial<WebsiteStamp> = {}): Partial<WebsiteStamp> {
  return { stampDate: new Date('2025-01-01T00:00:00Z'), ...overrides };
}

export function createStamp(
  dataSource: DataSource,
  overrides: Partial<WebsiteStamp> = {},
): Promise<WebsiteStamp> {
  return persist(dataSource, WebsiteStamp, buildStamp(overrides));
}
