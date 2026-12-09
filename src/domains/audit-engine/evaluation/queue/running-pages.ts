import { Queue } from 'bullmq';

import { PageStatus } from 'src/domains/inventory/page/page-contexts.entity';

/** An evaluation takes seconds: after this, a RUNNING page may be stuck. Same as the worker. */
const STUCK_AFTER_MINUTES = 5;

/** SQL condition: the page is not being evaluated right now. */
export const notBeingEvaluated = (prefix = '') => `(
  ${prefix}page_status <> '${PageStatus.RUNNING}'
  OR ${prefix}started_at IS NULL
  OR ${prefix}started_at < NOW() - INTERVAL '${STUCK_AFTER_MINUTES} minutes'
)`;

/**
 * SQL condition: no worker started on the page since it was selected to be queued. One
 * that did, finished or not, already set a status that must not go back to QUEUED.
 */
export const notStartedSince = (selectedAt: string) =>
  `(started_at IS NULL OR started_at < ${selectedAt})`;

/**
 * Drops the stuck pages whose job still exists: they are slow, not lost. Queuing them
 * again would be ignored by the queue and leave them marked as QUEUED.
 */
export async function withoutLiveJob<T extends { page_id: number; page_status: PageStatus }>(
  queue: Queue,
  contextId: number,
  pages: T[],
): Promise<T[]> {
  const kept: T[] = [];
  for (const page of pages) {
    const stuck = page.page_status === PageStatus.RUNNING;
    if (!stuck || !(await queue.getJob(`ctx-${contextId}-page-${page.page_id}`))) {
      kept.push(page);
    }
  }
  return kept;
}
