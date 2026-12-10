import { z } from 'zod';

// Guards of the job payloads read from Redis. They only validate: processors keep using job.data,
// so fields that are not listed here are neither removed nor changed.

const id = z.coerce.number().int().positive();

export const CrawlerJobSchema = z.object({
  crawlerId: id,
  websiteId: id,
  baseUrl: z.string().min(1),
});
