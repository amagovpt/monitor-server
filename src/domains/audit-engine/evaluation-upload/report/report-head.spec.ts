import { BadRequestException } from '@nestjs/common';
import { createHash } from 'crypto';
import { Readable } from 'stream';

import { MAX_HEAD_BYTES, readReportHead } from './report-head';
import { checkReport } from './report-rules';

const metadata = {
  title: 'Título com "aspas", ,"snapshot": e chavetas }{',
  url: 'https://www.a.pt/pagina',
  evaluatedAt: '2026-11-10T10:00:00.000Z',
};
// As the extension serialises it: the hash first, then the report in its own order
const file = (head: object = metadata, html = '<html>ç</html>') =>
  JSON.stringify({
    hash: createHash('sha256').update('x').digest('hex'),
    metadata: head,
    snapshot: { html },
    telemetry: {},
    scoring: {},
  });

const stream = (text: string, chunkSize = 7) => {
  const bytes = Buffer.from(text);
  const chunks: Buffer[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) chunks.push(bytes.subarray(i, i + chunkSize));
  return Readable.from(chunks, { objectMode: false });
};

const rest = async (source: Readable) => {
  const chunks: Buffer[] = [];
  for await (const chunk of source) chunks.push(chunk);
  return Buffer.concat(chunks);
};

describe('readReportHead', () => {
  it.each([7, 1000, 1_000_000])(
    'reads the head and loses nothing, in chunks of %i bytes',
    async (chunkSize) => {
      const text = file(metadata, 'ã'.repeat(100_000));
      const source = stream(text, chunkSize);

      const head = await readReportHead(source);

      expect(head.metadata).toEqual(metadata);
      expect(Buffer.concat([head.consumed, await rest(source)]).toString()).toBe(text);
    },
  );

  it('does not read a large report to the end', async () => {
    const source = stream(file(metadata, 'a'.repeat(5_000_000)), 1024);

    const head = await readReportHead(source);

    expect(head.consumed.length).toBeLessThan(2048);
    expect(source.readableEnded).toBe(false);
  });

  it.each([
    ['not JSON', 'hello'],
    ['an empty body', ''],
    ['another JSON', '{"a":1}'],
    ['a report without hash', file().replace('"hash"', '"other"')],
    ['a report without URL', file({ title: 't', evaluatedAt: metadata.evaluatedAt })],
    ['a broken head', `{"hash":,"snapshot":{}}`],
    ['no marker within the limit', ' '.repeat(MAX_HEAD_BYTES + 1) + file()],
  ])('rejects %s', async (_name, text) => {
    await expect(readReportHead(stream(text, 1000))).rejects.toThrow(BadRequestException);
  });
});

describe('checkReport', () => {
  const now = new Date('2026-12-07T12:00:00Z');
  const check =
    (url: string, evaluatedAt: string, pageUrl = 'https://www.a.pt/pagina', at = now) =>
    () =>
      checkReport({ url, evaluatedAt }, pageUrl, at);
  const url = 'https://www.a.pt/pagina';
  const date = '2026-11-10T10:00:00.000Z';

  it.each([
    ['the same URL', url],
    ['a trailing slash', `${url}/`],
    ['a fragment', `${url}#top`],
    ['the host in capitals', 'https://WWW.A.PT/pagina'],
  ])('accepts %s', (_name, reportUrl) => {
    expect(check(reportUrl, date)).not.toThrow();
  });

  it.each([
    ['another path', 'https://www.a.pt/outra'],
    ['another protocol', 'http://www.a.pt/pagina'],
    ['without www', 'https://a.pt/pagina'],
    ['other parameters', `${url}?x=1`],
    ['something that is not a URL', ''],
  ])('rejects %s', (_name, reportUrl) => {
    expect(check(reportUrl, date)).toThrow('another URL');
  });

  it('ignores the protocol when the page was stored without one', () => {
    expect(check(url, date, 'www.a.pt/pagina')).not.toThrow();
    expect(check('http://www.a.pt/pagina', date, 'www.a.pt/pagina')).not.toThrow();
  });

  it.each([
    ['the first instant of the quarter', '2026-09-30T23:00:00Z', true], // 00:00 in Lisbon
    ['the previous quarter', '2026-09-30T22:59:59Z', false],
    ['the same quarter of another year', '2025-11-10T10:00:00Z', false],
    ['slightly ahead of the clock', '2026-12-07T12:04:00Z', true],
    ['in the future', '2026-12-08T10:00:00Z', false],
    ['not a date', 'yesterday', false],
  ])('judges %s', (_name, evaluatedAt, accepted) => {
    if (accepted) expect(check(url, evaluatedAt)).not.toThrow();
    else expect(check(url, evaluatedAt)).toThrow(BadRequestException);
  });

  it('rejects last quarter just after midnight in Lisbon', () => {
    const newYear = new Date('2027-01-01T00:00:30Z');

    expect(check(url, '2026-12-31T23:59:00Z', url, newYear)).toThrow('current quarter');
  });
});
