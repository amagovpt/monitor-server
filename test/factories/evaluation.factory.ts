import { DataSource } from 'typeorm';

import { EvaluationContext } from 'src/domains/audit-engine/evaluation/entities/contexts-evaluation.entity';
import { EvaluationArtifact } from 'src/domains/audit-engine/evaluation/entities/evaluation-artifacts.entity';
import { Evaluation } from 'src/domains/audit-engine/evaluation/entities/evaluation.entity';
import {
  EvaluationsQuarterClosure,
  EvaluationsQuarterStatus,
} from 'src/domains/audit-engine/evaluation/entities/evaluations-quarter.entity';
import {
  EvaluationAspect,
  ManualEvaluation,
} from 'src/domains/audit-engine/manual-evaluation/manual-evaluation.entity';
import { persist } from './persist';
import { nextSequence } from './sequence';

export function buildEvaluation(overrides: Partial<Evaluation> = {}): Partial<Evaluation> {
  return { ...overrides };
}

/** Without a pageId, a page (and its website) is created. */
export function createEvaluation(
  dataSource: DataSource,
  overrides: Partial<Evaluation> = {},
): Promise<Evaluation> {
  return persist(dataSource, Evaluation, buildEvaluation(overrides));
}

export async function createEvaluationContext(
  dataSource: DataSource,
  link: { evaluationId: number; contextId: number },
): Promise<void> {
  await persist(dataSource, EvaluationContext, link);
}

export function buildEvaluationArtifact(
  overrides: Partial<EvaluationArtifact> = {},
): Partial<EvaluationArtifact> {
  return {
    artifactType: 'html',
    storageKey: `artifacts/${nextSequence()}.html`,
    fileSize: 1,
    mimeType: 'text/html',
    ...overrides,
  };
}

export function createEvaluationArtifact(
  dataSource: DataSource,
  overrides: Partial<EvaluationArtifact> = {},
): Promise<EvaluationArtifact> {
  return persist(dataSource, EvaluationArtifact, buildEvaluationArtifact(overrides));
}

export function buildQuarterClosure(
  overrides: Partial<EvaluationsQuarterClosure> = {},
): Partial<EvaluationsQuarterClosure> {
  return {
    quarter: 1,
    evaluationsProcessed: 0,
    status: EvaluationsQuarterStatus.PENDING,
    ...overrides,
  };
}

export function createQuarterClosure(
  dataSource: DataSource,
  overrides: Partial<EvaluationsQuarterClosure> = {},
): Promise<EvaluationsQuarterClosure> {
  return persist(dataSource, EvaluationsQuarterClosure, buildQuarterClosure(overrides));
}

export function buildManualEvaluation(
  overrides: Partial<ManualEvaluation> = {},
): Partial<ManualEvaluation> {
  return {
    aspect: EvaluationAspect.CONTENT,
    evaluationDate: new Date('2026-01-01'),
    complianceScore: 100,
    rawResult: {},
    ...overrides,
  };
}

export function createManualEvaluation(
  dataSource: DataSource,
  overrides: Partial<ManualEvaluation> = {},
): Promise<ManualEvaluation> {
  return persist(dataSource, ManualEvaluation, buildManualEvaluation(overrides));
}
