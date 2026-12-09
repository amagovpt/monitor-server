export class UploadUrlResponseDTO {
  /** Id of the upload: the Idempotency-Key, when one was sent */
  uploadId!: string;

  /** Address to PUT the report to, valid for 5 minutes. No authentication */
  url!: string;
}
