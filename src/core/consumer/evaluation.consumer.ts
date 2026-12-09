import { ClickHouseClient } from '@clickhouse/client';
import { Injectable, Inject, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { CLICKHOUSE_CLIENT } from 'src/core/clickhouse/clickhouse.constants';
import { IMetricData } from 'src/domains/audit-engine/evaluation/types';
import { REDIS_CLIENT, REDIS_STREAMS, REDIS_GROUPS } from 'src/redis/types';
import { EvaluationDebugger } from './evaluation-debugger';

export interface EvaluationResult {
  evaluation_id: number;
  institution_id: number;
  directory_id: number;
  website_id: number;
  page_id: number;
  evaluation_date: string;
  rules_counts: Record<string, number>;
  score: number;
}

type StreamEntry = [id: string, fields: string[] | null];
type ReadResult = [stream: string, entries: StreamEntry[]][] | null;
type ClaimResult = [nextId: string, entries: StreamEntry[], deleted?: string[]];

/** ClickHouse errors caused by the content of a row: sending it again cannot work. */
const DATA_ERROR_CODES = new Set([
  '27', // CANNOT_PARSE_INPUT_ASSERTION_FAILED
  '41', // CANNOT_PARSE_DATETIME
  '69', // ARGUMENT_OUT_OF_BOUND
  '72', // CANNOT_PARSE_NUMBER
  '130', // CANNOT_READ_ARRAY_FROM_TEXT
]);

const isDataError = (err: unknown) => DATA_ERROR_CODES.has((err as { code?: string }).code ?? '');

@Injectable()
export class EvaluationConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EvaluationConsumer.name);

  private readonly stream = REDIS_STREAMS.ANALYTICS_EVALUATION_BUFFER;
  private readonly group = REDIS_GROUPS.ANALYTICS_EVALUATION_GROUP;
  private readonly deadStream = `${REDIS_STREAMS.ANALYTICS_EVALUATION_BUFFER}:dead`;
  private readonly consumer = 'analytics-evaluation-main';
  /** Ids of the batch being sent, so that after a restart it is sent again as it was. */
  private readonly inflightKey = `${REDIS_STREAMS.ANALYTICS_EVALUATION_BUFFER}:inflight`;

  private readonly readCount = 500;
  private readonly blockMs = 2000;
  private readonly maxBatch = 1000;
  private readonly maxBuffer = 5000; // backpressure se o ClickHouse estiver em baixo
  private readonly flushIntervalMs = Number(process.env.EVAL_FLUSH_INTERVAL_MS ?? 60_000);

  private readonly blocking: Redis;
  private readonly dbg: EvaluationDebugger;

  private running = false;
  private runPromise?: Promise<void>;
  private lastHeartbeat = 0;

  private readonly buffer = new Map<string, IMetricData | IMetricData[]>();
  private bufferSince = 0;
  /** Sent and not confirmed yet. Nothing new is read until it is. */
  private inflight: string[] | null = null;
  private recovered = false;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(CLICKHOUSE_CLIENT) private readonly clickhouse: ClickHouseClient,
  ) {
    this.blocking = redis.duplicate();
    this.dbg = new EvaluationDebugger(this.logger, {
      redis,
      blocking: this.blocking,
      clickhouse,
      stream: this.stream,
      group: this.group,
      consumer: this.consumer,
    });
  }

  async onModuleInit() {
    await this.dbg.redisState('Before do ensureGroup');
    await this.ensureGroup();
    await this.dbg.redisState('After do ensureGroup');

    void this.warnIfNotDeduplicating();

    this.running = true;
    this.runPromise = this.run();
    this.logger.log(`Consuming "${this.stream}" (group=${this.group}, consumer=${this.consumer})`);
  }

  async onModuleDestroy() {
    this.running = false;
    await this.runPromise;

    try {
      // Before the recovery ends the buffer is incomplete, and must not become a batch
      if (this.recovered) await this.flush();
    } catch (err) {
      this.logger.error(
        `Shutdown with ${this.buffer.size} messages pending insertion (remain pending in Redis): ${(err as Error).message}`,
      );
    }
    await this.blocking.quit();
  }
  // --- Ensure group exists or create it if missing
  private async ensureGroup() {
    try {
      await this.redis.xgroup('CREATE', this.stream, this.group, '0', 'MKSTREAM');
      this.dbg.log(`group "${this.group}" created`);
    } catch (e: any) {
      if (!e.message.includes('BUSYGROUP')) throw e;
      this.dbg.log(`group "${this.group}" already existed`);
    }
  }

  /** Without this table setting ClickHouse ignores the token, with no error. */
  private async warnIfNotDeduplicating() {
    try {
      const result = await this.clickhouse.query({
        query: `SELECT create_table_query AS ddl FROM system.tables
                WHERE database = currentDatabase() AND name = 'evaluations_temp'`,
        format: 'JSONEachRow',
      });
      const [table] = await result.json<{ ddl: string }>();
      if (!/non_replicated_deduplication_window\s*=\s*[1-9]/.test(table?.ddl ?? '')) {
        this.logger.warn(
          'evaluations_temp has no non_replicated_deduplication_window: retries can duplicate rows',
        );
      }
    } catch (err) {
      this.logger.warn(`Could not check the deduplication setting: ${(err as Error).message}`);
    }
  }

  // ───────────────────────── bootstrap ─────────────────────────

  private async run() {
    // Retried until it works: reading new messages first would change the batch to send again
    while (this.running && !this.recovered) {
      try {
        this.dbg.log('run: adopting old consumers...');
        await this.adoptOldConsumers();
        this.dbg.log('run: recovering own pending...');
        await this.recoverOwnPending();
      } catch (err) {
        this.logger.error(`Initial recovery failed: ${(err as Error).stack}`);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    this.dbg.log('run: entering main loop');
    await this.loop();
  }

  // Get pending messages from old consumers and recover own pending messages
  private async adoptOldConsumers() {
    let cursor = '0-0';
    let total = 0;
    do {
      const [next, entries] = (await this.redis.xautoclaim(
        this.stream,
        this.group,
        this.consumer,
        0,
        cursor,
        'COUNT',
        1000,
      )) as unknown as ClaimResult;
      this.dbg.log(`XAUTOCLAIM: cursor=${cursor} -> next=${next}, entradas=${entries.length}`);
      total += entries.length;
      cursor = next;
    } while (cursor !== '0-0');

    if (total) this.logger.warn(`Adopted ${total} messages from old consumers`);
  }

  // Read this consumer's pending messages (including adopted ones) and insert them into the buffer
  private async recoverOwnPending() {
    let cursor = '0';

    while (this.running) {
      const res = (await (this.redis as any).xreadgroup(
        'GROUP',
        this.group,
        this.consumer,
        'COUNT',
        this.readCount,
        'STREAMS',
        this.stream,
        cursor,
      )) as ReadResult;

      const entries = res?.[0]?.[1] ?? [];
      this.dbg.log(`XREADGROUP pending (cursor=${cursor}): ${entries.length} entries`);
      if (entries.length === 0) break;

      this.dbg.log(() => `example: ${JSON.stringify(entries[0]).slice(0, 300)}`);
      cursor = entries[entries.length - 1][0];
      await this.addToBuffer(entries);
    }
    if (!this.running) return;

    await this.restoreInflight();
    // What was pending goes out without waiting for the flush interval
    if (this.buffer.size) this.bufferSince = 1;
    this.recovered = true;
    this.dbg.log(`run: recovery completed, buffer=${this.buffer.size}`);
  }

  private async restoreInflight() {
    const record = await this.redis.get(this.inflightKey);
    if (!record) return;

    const recorded = JSON.parse(record) as string[];
    const ids = recorded.filter((id) => this.buffer.has(id));
    if (ids.length !== recorded.length) {
      this.logger.warn(`${recorded.length - ids.length} messages of the unconfirmed batch are gone`);
    }
    this.inflight = ids.length ? ids : null;
  }

  // ───────────────────────── Loop principal ─────────────────────────

  private async loop() {
    while (this.running) {
      try {
        // The unconfirmed batch is retried alone: a different one could duplicate rows
        if (this.inflight) await this.flush();

        if (this.buffer.size < this.maxBuffer) {
          await this.readNew();
        } else {
          await new Promise((r) => setTimeout(r, 1000));
        }

        if (this.dbg.enabled && Date.now() - this.lastHeartbeat > 10_000) {
          this.lastHeartbeat = Date.now();
          const len = await this.redis.xlen(this.stream);
          this.dbg.log(
            `heartbeat: buffer=${this.buffer.size} xlen=${len} idadeBuffer=${this.bufferSince ? Date.now() - this.bufferSince : 0}ms`,
          );
        }

        if (this.shouldFlush()) await this.flush();
      } catch (err) {
        this.logger.error(`Error in loop: ${(err as Error).stack}`);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  private async readNew() {
    const res = (await (this.blocking as any).xreadgroup(
      'GROUP',
      this.group,
      this.consumer,
      'COUNT',
      this.readCount,
      'BLOCK',
      this.blockMs,
      'STREAMS',
      this.stream,
      '>',
    )) as ReadResult;

    const entries = res?.[0]?.[1] ?? [];
    if (entries.length) {
      this.dbg.log(
        () =>
          `readNew: ${entries.length} new. Example: ${JSON.stringify(entries[0]).slice(0, 300)}`,
      );
      await this.addToBuffer(entries);
    }
  }

  private async addToBuffer(entries: StreamEntry[]) {
    for (const [id, fields] of entries) {
      if (!fields || this.buffer.has(id)) continue;

      try {
        this.buffer.set(id, JSON.parse(fields[1]) as IMetricData | IMetricData[]);
        if (this.bufferSince === 0) this.bufferSince = Date.now();
      } catch {
        // invalid message will never pass: dead letter + ACK
        this.logger.error(`Invalid JSON in ${id}, moved to ${this.deadStream}`);
        await this.redis.xadd(
          this.deadStream,
          '*',
          'original_id',
          id,
          'fields',
          JSON.stringify(fields),
        );
        await this.redis.xack(this.stream, this.group, id);
        await this.redis.xdel(this.stream, id);
      }
    }
  }

  private shouldFlush(): boolean {
    if (this.buffer.size === 0) return false;
    return (
      this.buffer.size >= this.maxBatch || Date.now() - this.bufferSince >= this.flushIntervalMs
    );
  }

  /** Throws if ClickHouse is unavailable: the batch stays in flight and is retried. */
  private async flush() {
    if (!this.inflight) {
      if (this.buffer.size === 0) return;
      await this.seal([...this.buffer.keys()]);
    }
    const ids = this.inflight!;

    try {
      await this.insert(ids);
    } catch (err) {
      this.logger.error(`INSERT ClickHouse failed: ${(err as Error).message}`);
      if (!isDataError(err)) throw err;
      return this.insertOneByOne(ids);
    }
    await this.confirm(ids);
    this.logger.log(`Batch of ${ids.length} inserted.`);
  }

  /** Finds the bad messages of a rejected batch, and lets the others through. */
  private async insertOneByOne(ids: string[]) {
    for (const id of ids) {
      await this.seal([id]);
      try {
        await this.insert([id]);
      } catch (err) {
        if (!isDataError(err)) throw err;
        this.logger.error(`Message ${id} rejected, moved to ${this.deadStream}`);
        await this.redis.xadd(
          this.deadStream,
          '*',
          'original_id',
          id,
          'fields',
          JSON.stringify(['data', JSON.stringify(this.buffer.get(id))]),
          'error',
          (err as Error).message,
        );
      }
      await this.confirm([id]);
    }
  }

  private async seal(ids: string[]) {
    await this.redis.set(this.inflightKey, JSON.stringify(ids));
    this.inflight = ids;
  }

  private async insert(ids: string[]) {
    await this.clickhouse.insert({
      table: 'evaluations_temp',
      values: ids.flatMap((id) => this.buffer.get(id)!),
      format: 'JSONEachRow',
      // The same batch is only inserted once. A different batch never has the same token.
      clickhouse_settings: {
        insert_deduplication_token: `${ids[0]}_${ids[ids.length - 1]}_${ids.length}`,
      },
    });
  }

  private async confirm(ids: string[]) {
    const results = await this.redis
      .multi()
      .xack(this.stream, this.group, ...ids)
      .xdel(this.stream, ...ids)
      .del(this.inflightKey)
      .exec();
    const failed = results?.find(([error]) => error)?.[0];
    if (failed) throw failed;

    ids.forEach((id) => this.buffer.delete(id));
    this.inflight = null;
    this.bufferSince = this.buffer.size ? Date.now() : 0;
  }
}
