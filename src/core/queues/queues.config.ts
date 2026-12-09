export const QUEUE_NAMES = {
  //Crawling Queues
  CRAWL_PRIVATE: 'crawl-queue-private',
  CRAWL_PRIVATE_DLQ: 'crawl-queue-private-dlq',
  CRAWL_PUBLIC: 'crawl-queue-public',
  CRAWL_PUBLIC_DLQ: 'crawl-queue-public-dlq',
  //Extraction Queues for pages for evaluation
  WEBSITE_EXTRACTION: 'website-extraction',
  PUBLIC_PAGE_DISPATCH: 'public-page-dispatch',
  PRIVATE_PAGE_DISPATCH: 'private-page-dispatch',
  //Evaluation processing Queues
  EVAL_PUBLIC: 'evaluation-queue-public',
  EVAL_PUBLIC_DLQ: 'evaluation-queue-public-dlq',
  EVAL_PRIVATE: 'evaluation-queue-private',
  EVAL_PRIVATE_DLQ: 'evaluation-queue-private-dlq',
  EVAL_PRIVATE_ROLLBACK: 'evaluation-queue-private-rollback',
  EVAL_PRIVATE_ROLLBACK_DLQ: 'evaluation-queue-private-rollback-dlq',
  //Global AMS evaluation, apart from the other private evaluations
  QUARTERLY_PAGE_DISPATCH: 'quarterly-ams-page-dispatch',
  EVAL_QUARTERLY: 'evaluation-queue-quarterly-ams',
  // Reports uploaded from the extension: no browser needed, and nothing else waits on them
  EVAL_UPLOAD: 'evaluation-queue-upload-ams',
  EVAL_UPLOAD_DLQ: 'evaluation-queue-upload-ams-dlq',
  EVAL_QUARTERLY_DLQ: 'evaluation-queue-quarterly-ams-dlq',
  //Evaluation Storage Queues
  //Authorization Queue
  AUTHORIZATION: 'authorization-queue',
  //Outbox messages that could not be processed, kept for inspection
  OUTBOX_DLQ: 'outbox-dlq',
  //General Resource Decoupled Actions Queues
  EVALUATION_RESOURCE: 'evaluation-resource-queue',
  EVALUATION_RESOURCE_DLQ: 'evaluation-resource-queue-dlq',
};

/**
 * Their jobs go with a page status in the database: removing one here would leave the
 * page QUEUED, and so never evaluated again.
 */
export const EVALUATION_QUEUES = new Set([
  QUEUE_NAMES.EVAL_PUBLIC,
  QUEUE_NAMES.EVAL_PRIVATE,
  QUEUE_NAMES.EVAL_QUARTERLY,
  QUEUE_NAMES.PUBLIC_PAGE_DISPATCH,
  QUEUE_NAMES.PRIVATE_PAGE_DISPATCH,
  QUEUE_NAMES.QUARTERLY_PAGE_DISPATCH,
  QUEUE_NAMES.EVAL_UPLOAD,
]);

export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 5000,
  },
  removeOnComplete: true,
  removeOnFail: false,
};
