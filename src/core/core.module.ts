import { Module } from '@nestjs/common';
import { AuthModule } from './authentication/auth.module';
import { QueuesModule } from './queues/queues.module';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ResponseTransformInterceptor } from './interceptors/response.interceptor';
import { OutboxModule } from './outbox/outbox.module';
import { AppCacheModule } from './cache/cache.module';

const modules = [QueuesModule, AuthModule, OutboxModule, AppCacheModule];

@Module({
  imports: modules,
  exports: modules,
  providers: [
    {
      provide: APP_INTERCEPTOR,
      useClass: ResponseTransformInterceptor,
    },
  ],
})
export class CoreModule {}
