import { CrawlPublicWorker } from '../../discovery/crawler-website/processors/crawler-public.processor';
import { EvaluationPublicEventsListener } from './events/evaluation-public.event';
import { EvaluationPublicDlqProcessor } from './processors/evaluation-public-dlq.processor';

/** MyMonitor users must only hear about their own evaluations and crawls. */
describe('events of the public queues', () => {
  const publisher = { notifyUser: jest.fn(), broadcastToGroups: jest.fn() };
  const data = { userId: 7, websiteId: 1, pageId: 2, crawlerId: 3, baseUrl: 'https://a.pt' };
  const job = { id: '1', data, attemptsMade: 3, opts: { attempts: 3 }, finishedOn: 1 } as any;

  // Only the publisher matters here; the other dependencies are stand-ins
  const stub = { add: jest.fn(), update: jest.fn(), getJob: jest.fn().mockResolvedValue(job) };
  const build = <T>(Type: new (...args: any[]) => T): T => {
    const instance = Object.create(Type.prototype);
    return Object.assign(instance, {
      SsePublisherService: publisher,
      ssePublisherService: publisher,
      evaluationQueue: stub,
      dlqQueue: stub,
      crawlerWebsiteRepository: stub,
      logger: { error: jest.fn(), log: jest.fn(), warn: jest.fn() },
    });
  };

  const events = build(EvaluationPublicEventsListener);
  const dlq = build(EvaluationPublicDlqProcessor);
  const crawler = build(CrawlPublicWorker);

  beforeEach(() => jest.clearAllMocks());

  it.each<[string, () => unknown]>([
    ['evaluation:started', () => events.onActive({ jobId: '1' })],
    ['evaluation:progress', () => events.onProgress({ jobId: '1', data: 50 })],
    [
      'evaluation:completed',
      () => events.onCompleted({ jobId: '1', returnvalue: { createdById: 7 } as any }),
    ],
    ['evaluation:failed', () => dlq.process({ data: { data, failedReason: 'x' } } as any)],
    ['crawler:started', () => crawler.onActive(job)],
    ['crawler:progress', () => crawler.onProgress(job, 50)],
    ['crawler:failed', () => crawler.onFailed(job, new Error('x'))],
    ['crawler:completed', () => crawler.onCompleted(job, undefined)],
  ])('%s goes to the owner and to nobody else', async (event, emit) => {
    await emit();

    expect(publisher.notifyUser).toHaveBeenCalledTimes(1);
    expect(publisher.notifyUser).toHaveBeenCalledWith(7, event, expect.anything());
    expect(publisher.broadcastToGroups).not.toHaveBeenCalled();
  });
});
