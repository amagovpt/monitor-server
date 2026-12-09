import { Job, JobType, Queue } from 'bullmq';
import { DataSource } from 'typeorm';

import { PageStatus } from 'src/domains/inventory/page/page-contexts.entity';

export const NOT_RUNNING: JobType[] = ['waiting', 'delayed', 'prioritized'];

const CHUNK = 500;
const MARKER_SECONDS = 7 * 24 * 60 * 60;
const marker = (queue: Queue) => `evaluation-cancelled:${queue.name}`;

/** Tells the page extractors that feed this queue to stop. */
export async function markCancelled(queue: Queue): Promise<void> {
  const client = await queue.getBackend().client;
  await client.set(marker(queue), Date.now(), { EX: MARKER_SECONDS });
}

/** Whether the queue was cancelled after this extraction was asked for. */
export async function isCancelled(queue: Queue, extraction: Job): Promise<boolean> {
  const client = await queue.getBackend().client;
  const cancelledAt = await client.get(marker(queue));
  return !!cancelledAt && extraction.timestamp <= Number(cancelledAt);
}

/**
 * Removes the jobs that no worker ever took, and returns how many. The others are left to
 * finish: they may already have written something that only the worker knows how to undo.
 */
export async function removeNeverStarted(jobs: (Job | undefined)[]): Promise<number> {
  const idle = jobs.filter((job): job is Job => !!job && !job.attemptsStarted && !job.attemptsMade);
  let removed = 0;
  for (let i = 0; i < idle.length; i += CHUNK) {
    const results = await Promise.all(
      idle.slice(i, i + CHUNK).map((job) =>
        job.remove().then(
          () => 1,
          () => 0, // a worker took it meanwhile
        ),
      ),
    );
    removed += results.reduce<number>((total, result) => total + result, 0);
  }
  return removed;
}

/**
 * A QUEUED page with no job in any of the queues of its context would stay QUEUED forever:
 * it goes back to EVALUATED, if it has an evaluation, or to PENDING.
 */
export async function releaseQueuedPages(
  dataSource: DataSource,
  contextId: number,
  queues: Queue[],
  pageIds?: number[],
): Promise<void> {
  // Read before the jobs: a page is only marked QUEUED after its job exists
  const queued: { page_id: number }[] = await dataSource.query(
    `SELECT page_id FROM page_contexts
     WHERE context_id = $1 AND page_status = $2 AND ($3::int[] IS NULL OR page_id = ANY($3))`,
    [contextId, PageStatus.QUEUED, pageIds ?? null],
  );

  for (let i = 0; i < queued.length; i += CHUNK) {
    const ids = await Promise.all(
      queued.slice(i, i + CHUNK).map(async ({ page_id }) => {
        const jobId = `ctx-${contextId}-page-${page_id}`;
        const jobs = await Promise.all(queues.map((queue) => queue.getJob(jobId)));
        return jobs.some(Boolean) ? null : page_id;
      }),
    );

    await dataSource.query(
      `UPDATE page_contexts pc
       SET page_status = (CASE WHEN EXISTS (
             SELECT 1 FROM evaluations e
             INNER JOIN evaluation_contexts ec ON ec.evaluation_id = e.id
             WHERE e.page_id = pc.page_id AND ec.context_id = pc.context_id AND e.score IS NOT NULL
           ) THEN 'EVALUATED' ELSE 'PENDING' END)::page_status_enum
       WHERE pc.context_id = $1 AND pc.page_id = ANY($2::int[]) AND pc.page_status = $3`,
      [contextId, ids.filter((id) => id !== null), PageStatus.QUEUED],
    );
  }
}

/** For an extractor that was cancelled while queueing a chunk: takes that chunk back. */
export async function withdraw(
  dataSource: DataSource,
  queue: Queue,
  contextId: number,
  pageIds: number[],
): Promise<void> {
  const jobs = await Promise.all(
    pageIds.map((pageId) => queue.getJob(`ctx-${contextId}-page-${pageId}`)),
  );
  await removeNeverStarted(jobs);
  await releaseQueuedPages(dataSource, contextId, [queue], pageIds);
}
