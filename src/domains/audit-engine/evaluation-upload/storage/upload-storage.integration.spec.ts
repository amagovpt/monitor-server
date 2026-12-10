import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { createHash } from 'crypto';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

import { MAX_HEAD_BYTES, readReportHead } from '../report/report-head';
import { UploadStorage, uploadPath } from './upload-storage';

/**
 * The signed URL used as the browser uses it, against an S3 mock. The mock does not check
 * signatures, so that the signature is accepted is only proven against AWS.
 */
describe('UploadStorage', () => {
  let container: StartedTestContainer;
  let storage: UploadStorage;

  beforeAll(async () => {
    container = await new GenericContainer('adobe/s3mock:latest')
      .withExposedPorts(9090)
      .withWaitStrategy(Wait.forListeningPorts())
      .start();
    const config = {
      endpoint: `http://${container.getHost()}:${container.getMappedPort(9090)}`,
      region: 'eu-west-1',
      forcePathStyle: true,
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    };
    await new S3Client(config).send(new CreateBucketCommand({ Bucket: 'reports' }));
    storage = new UploadStorage('reports', config);
  }, 180_000);

  afterAll(async () => {
    await container?.stop();
  });

  const path = uploadPath(7, 'a1b2');
  const put = async (body: string) => {
    const url = await storage.createUploadUrl(path);
    const res = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    expect(res.status).toBe(200);
    return new URL(url);
  };
  const report = (html: string) =>
    JSON.stringify({
      hash: createHash('sha256').update('x').digest('hex'),
      metadata: { title: 't', url: 'https://a.pt', evaluatedAt: '2026-11-10T10:00:00.000Z' },
      snapshot: { html },
    });

  it('signs a short-lived URL for that file only, with no checksum of the body', async () => {
    const url = new URL(await storage.createUploadUrl(path));

    expect(url.pathname).toBe('/reports/evaluations_upload/7/a1b2.json');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.search.toLowerCase()).not.toContain('checksum');
  });

  it('reads only the start of a large file, and its full size', async () => {
    const body = report('a'.repeat(5_000_000));
    await put(body);

    const file = await storage.open(path);

    expect(file!.size).toBe(Buffer.byteLength(body));
    const head = await readReportHead(file!.start);
    expect(head.metadata.url).toBe('https://a.pt');
    expect(head.consumed.length).toBeLessThanOrEqual(MAX_HEAD_BYTES + 1024);
    file!.start.destroy();
  });

  it('tells apart a file never sent, an empty one and a deleted one', async () => {
    expect(await storage.open(uploadPath(7, 'never'))).toBeNull();

    await put('');
    expect((await storage.open(path))!.size).toBe(0);

    await storage.delete(path);
    expect(await storage.open(path)).toBeNull();
  });
});
