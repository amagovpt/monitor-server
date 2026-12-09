import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';

import { EvaluationUploadController } from './evaluation-upload.controller';
import { EvaluationUpload } from './evaluation-upload.entity';
import { EvaluationUploadEventsListener } from './events/evaluation-upload.events';
import { EvaluationUploadService } from './evaluation-upload.service';
import { UploadStorage } from './storage/upload-storage';

/** Reports of the AccessMonitor extension, evaluated by monitor-evaluations. */
@Module({
  imports: [TypeOrmModule.forFeature([EvaluationUpload])],
  controllers: [EvaluationUploadController],
  providers: [
    EvaluationUploadService,
    EvaluationUploadEventsListener,
    {
      provide: UploadStorage,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new UploadStorage(config.get<string>('AWS_S3_BUCKET_NAME') ?? '', {
          region: config.getOrThrow<string>('AWS_REGION'),
        }),
    },
  ],
})
export class EvaluationUploadModule {}
