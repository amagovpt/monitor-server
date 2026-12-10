import { z } from 'zod';

// Guards of the job payloads read from Redis. They only validate: processors keep using job.data,
// so fields that are not listed here are neither removed nor changed.

const id = z.coerce.number().int().positive();

export const PageDispatchJobSchema = z.object({
  contextId: id,
  websiteId: id,
  lastPageId: z.coerce.number().int().nonnegative().nullish(),
});

/** A dead letter job without the original data is accepted: it is skipped with a warning. */
export const EvaluationDlqJobSchema = z.object({
  data: z.object({ websiteId: id, pageId: id }).nullish(),
  failedReason: z.string().nullish(),
});
