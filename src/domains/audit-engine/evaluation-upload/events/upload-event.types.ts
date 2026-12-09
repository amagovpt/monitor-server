/** Outbox event type, routed to the upload queue. */
export const UPLOAD_EVENT = 'evaluation-upload';

/** What the worker receives, next to the `outboxId`. Same shape in monitor-evaluations. */
export interface UploadPayload {
  uploadId: string;
  s3Path: string;
  websiteId: number;
  pageId: number;
  url: string;
  userId: number;
  institutionId: number;
  directoryIds: number[];
}

export interface UploadPublishEventOptions {
  aggregateType: string;
  aggregateId: number;
  eventType: typeof UPLOAD_EVENT;
  payload: UploadPayload;
}
