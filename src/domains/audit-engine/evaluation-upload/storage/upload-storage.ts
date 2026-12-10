import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ClientConfig,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'stream';

import { MAX_HEAD_BYTES } from '../report/report-head';

export const UPLOAD_URL_SECONDS = 5 * 60;

/** The bucket expires this prefix: files never confirmed need no cleanup of their own. */
export const uploadPath = (pageId: number, uploadId: string) =>
  `evaluations_upload/${pageId}/${uploadId}.json`;

/** The files that the browser puts in S3, which the server only reads the start of. */
export class UploadStorage {
  private readonly client: S3Client;

  constructor(
    private readonly bucket: string,
    config: S3ClientConfig,
  ) {
    // Otherwise the signed URL carries a checksum of an empty body, and S3 refuses the file
    this.client = new S3Client({ ...config, requestChecksumCalculation: 'WHEN_REQUIRED' });
  }

  /** Where the browser sends the file, with a PUT. */
  createUploadUrl(path: string): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: path,
      ContentType: 'application/json',
    });
    return getSignedUrl(this.client, command, { expiresIn: UPLOAD_URL_SECONDS });
  }

  /** The first bytes of the file and its total size, or null if it was never sent. */
  async open(path: string): Promise<{ start: Readable; size: number } | null> {
    try {
      const { Body, ContentRange, ContentLength } = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: path,
          Range: `bytes=0-${MAX_HEAD_BYTES + 1023}`,
        }),
      );
      // "bytes 0-66559/10485760"
      const size = Number(ContentRange?.split('/')[1] ?? ContentLength ?? 0);
      return { start: Body as Readable, size };
    } catch (error) {
      const { name } = error as Error;
      if (name === 'NoSuchKey') return null;
      // An empty file has no first byte to give
      if (name === 'InvalidRange') return { start: Readable.from([]), size: 0 };
      throw error;
    }
  }

  async delete(path: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: path }));
  }
}
