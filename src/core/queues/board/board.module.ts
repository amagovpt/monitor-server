import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BullBoardQueueOptions } from '@bull-board/nestjs/dist/bull-board.types';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';

import { RedisModule } from 'src/redis/redis.module';
import { EVALUATION_QUEUES } from '../queues.config';
import { BoardAccessService } from './board-access.service';

@Module({
  imports: [RedisModule],
  providers: [BoardAccessService],
  exports: [BoardAccessService],
})
export class BoardAccessModule {}

export const boardRoute = (config: ConfigService): string =>
  config.get<string>('BULL_BOARD_ROUTE') || '/admin/queues';

/** The board itself, closed to everyone but AMS managers. */
export const boardRootOptions = {
  imports: [BoardAccessModule],
  inject: [ConfigService, BoardAccessService],
  useFactory: (config: ConfigService, access: BoardAccessService) => ({
    route: boardRoute(config),
    adapter: ExpressAdapter,
    middleware: access.middleware(boardRoute(config)),
  }),
};

/** Evaluation queues can only be looked at: removing a job leaves its page QUEUED. */
export const boardQueue = (name: string): BullBoardQueueOptions => ({
  name,
  adapter: BullMQAdapter,
  options: { readOnlyMode: EVALUATION_QUEUES.has(name) },
});
