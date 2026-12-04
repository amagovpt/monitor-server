import { EventType } from 'src/core/outbox/types';

export const ACTION_REGISTRY = {
  EVALUATION_DELETE: 'EVALUATION_DELETED',
  EVALUATION_REPORT: 'EVALUATION_UPDATED',
} as const satisfies Record<string, EventType>;
export type RegistryKey = (typeof ACTION_REGISTRY)[keyof typeof ACTION_REGISTRY];
