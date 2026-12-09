import { BadRequestException } from '@nestjs/common';
import { Readable } from 'stream';

/**
 * The extension writes `{"hash":…,"metadata":{…},"snapshot":{…`, so what is needed to
 * accept a report is in its first bytes. The marker cannot occur inside a string, where
 * quotes are escaped.
 */
const END_OF_HEAD = Buffer.from(',"snapshot":');
export const MAX_HEAD_BYTES = 64 * 1024;

export interface ReportHead {
  hash: string;
  metadata: { title: string; url: string; evaluatedAt: string };
  /** Bytes already taken from the stream, to be written before the rest of it */
  consumed: Buffer;
}

const invalid = () =>
  new BadRequestException('Not a report exported by the AccessMonitor extension.');

/** Reads only the start of the report and leaves the stream paused for the rest. */
export function readReportHead(source: Readable): Promise<ReportHead> {
  return new Promise((resolve, reject) => {
    let consumed = Buffer.alloc(0);

    const stop = () => {
      source.off('data', onData).off('end', onEnd).off('error', onError);
      source.pause();
    };
    const onEnd = () => {
      stop();
      reject(invalid());
    };
    const onError = (error: Error) => {
      stop();
      reject(error);
    };
    const onData = (chunk: Buffer) => {
      consumed = Buffer.concat([consumed, chunk]);
      const end = consumed.indexOf(END_OF_HEAD);
      if (end === -1 && consumed.length <= MAX_HEAD_BYTES) return;

      stop();
      try {
        if (end === -1 || end > MAX_HEAD_BYTES) throw invalid();
        resolve({ ...parse(consumed.subarray(0, end)), consumed });
      } catch (error) {
        reject(error);
      }
    };

    source.on('data', onData).on('end', onEnd).on('error', onError);
    source.resume();
  });
}

/** What JSON.parse gives for the start of a report, before it is checked. */
interface ParsedReport {
  hash?: unknown;
  metadata?: Record<string, unknown>;
}

function parse(head: Buffer): Omit<ReportHead, 'consumed'> {
  let report: ParsedReport | null;
  try {
    report = JSON.parse(`${head.toString('utf8')}}`);
  } catch {
    throw invalid();
  }

  const { hash, metadata }: ParsedReport = report ?? {};
  const texts = [metadata?.title, metadata?.url, metadata?.evaluatedAt];
  if (
    typeof hash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(hash) ||
    texts.some((value) => typeof value !== 'string')
  ) {
    throw invalid();
  }
  return { hash, metadata: metadata as ReportHead['metadata'] };
}
