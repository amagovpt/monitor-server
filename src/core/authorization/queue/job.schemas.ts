import { z } from 'zod';
import { AUTHORIZATION_ACTION } from '../registry/registry.keys';

// Guards of the job payloads read from Redis. They only validate: processors keep using job.data,
// so fields that are not listed here are neither removed nor changed.

export const AuthorizationJobSchema = z.object({
  outboxId: z.string().min(1),
  payload: z.object({ action: z.enum(AUTHORIZATION_ACTION) }),
});
