import { AuthorizationJobSchema } from 'src/core/authorization/queue/job.schemas';
import { AUTHORIZATION_ACTION } from 'src/core/authorization/registry/registry.keys';
import { CrawlerJobSchema } from 'src/domains/audit-engine/discovery/crawler-website/processors/job.schemas';
import { EvaluationDlqJobSchema, PageDispatchJobSchema } from './job.schemas';

describe('job payload guards', () => {
  it('accepts the payloads the producers send', () => {
    const accepted = [
      PageDispatchJobSchema.safeParse({ contextId: 1, websiteId: 2 }),
      PageDispatchJobSchema.safeParse({
        contextId: 1,
        websiteId: '2',
        userId: null,
        lastPageId: 0,
      }),
      CrawlerJobSchema.safeParse({
        crawlerId: 1,
        websiteId: 2,
        baseUrl: 'example.pt',
        maxDepth: 1,
      }),
      AuthorizationJobSchema.safeParse({
        outboxId: 'a',
        payload: { action: AUTHORIZATION_ACTION.WEBSITE_CREATE, resourceId: 1 },
      }),
      EvaluationDlqJobSchema.safeParse({ data: { websiteId: 1, pageId: 2, directoryIds: null } }),
      EvaluationDlqJobSchema.safeParse({}),
    ];

    expect(accepted.map((result) => result.success)).toEqual(accepted.map(() => true));
  });

  it('rejects incomplete or unknown payloads', () => {
    const rejected = [
      PageDispatchJobSchema.safeParse({ contextId: 1 }),
      PageDispatchJobSchema.safeParse({ contextId: null, websiteId: 2 }),
      CrawlerJobSchema.safeParse({ websiteId: 2, baseUrl: 'example.pt' }),
      AuthorizationJobSchema.safeParse({ outboxId: 'a', payload: { action: 'nope' } }),
      EvaluationDlqJobSchema.safeParse({ data: { websiteId: 1 } }),
    ];

    expect(rejected.map((result) => result.success)).toEqual(rejected.map(() => false));
  });
});
