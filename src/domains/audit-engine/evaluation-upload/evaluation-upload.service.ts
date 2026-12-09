import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';

import { OutboxService } from 'src/core/outbox/outbox.service';
import { ContextEnum, ContextMap } from 'src/domains/inventory/context/context.enum';
import { UploadResponseDTO } from './dto/upload-response.dto';
import { UploadUrlResponseDTO } from './dto/upload-url-response.dto';
import { EvaluationUpload } from './evaluation-upload.entity';
import { UPLOAD_EVENT, UploadPublishEventOptions } from './events/upload-event.types';
import { readReportHead } from './report/report-head';
import { checkReport, MAX_REPORT_BYTES } from './report/report-rules';
import { UploadStorage, uploadPath } from './storage/upload-storage';

interface TargetPage {
  url: string;
  institutionId: number;
  directoryIds: number[];
}

/**
 * Reports of the AccessMonitor extension. The browser puts the file in S3; only its start
 * is read here, and the worker validates and stores the rest.
 */
@Injectable()
export class EvaluationUploadService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: UploadStorage,
    private readonly outbox: OutboxService,
  ) {}

  private get uploads() {
    return this.dataSource.getRepository(EvaluationUpload);
  }

  /**
   * The idempotency key, when given, is the id of the upload: a repeated request gets the
   * same one, and so it is recorded only once.
   */
  async requestUpload(
    websiteId: number,
    pageId: number,
    idempotencyKey?: string,
  ): Promise<UploadUrlResponseDTO> {
    if (idempotencyKey !== undefined && !isUUID(idempotencyKey)) {
      throw new BadRequestException('The Idempotency-Key must be a UUID.');
    }
    await this.findPage(websiteId, pageId);

    // As Postgres returns it: the S3 path is built from it, and S3 tells the cases apart
    const uploadId = idempotencyKey?.toLowerCase() ?? randomUUID();
    await this.findUpload(uploadId, pageId);
    const url = await this.storage.createUploadUrl(uploadPath(pageId, uploadId));
    return { uploadId, url };
  }

  /** Called once the file is in S3. Safe to repeat. */
  async confirmUpload(
    websiteId: number,
    pageId: number,
    uploadId: string,
    userId: number,
  ): Promise<UploadResponseDTO> {
    const page = await this.findPage(websiteId, pageId);

    const existing = await this.findUpload(uploadId, pageId);
    if (existing) return UploadResponseDTO.from(existing);

    const s3Path = uploadPath(pageId, uploadId);
    await this.checkFile(s3Path, page.url);

    const upload = this.uploads.create({ id: uploadId, pageId, createdById: userId, s3Path });
    const record = this.dataSource.transaction(async (manager) => {
      // Fails on the primary key if two requests complete the same upload
      await manager.insert(EvaluationUpload, upload);
      await this.outbox.putInOutbox<UploadPublishEventOptions>(manager, {
        aggregateType: 'EVALUATION',
        aggregateId: pageId,
        eventType: UPLOAD_EVENT,
        payload: {
          uploadId,
          s3Path,
          websiteId,
          pageId,
          url: page.url,
          userId,
          institutionId: page.institutionId,
          directoryIds: page.directoryIds,
        },
      });
    });
    try {
      await record;
    } catch (error) {
      // The other request recorded it first: both get the same answer
      const recorded = await this.findUpload(uploadId, pageId);
      if (recorded) return UploadResponseDTO.from(recorded);
      throw error;
    }
    return UploadResponseDTO.from(await this.uploads.findOneByOrFail({ id: uploadId }));
  }

  async listPageUploads(websiteId: number, pageId: number): Promise<UploadResponseDTO[]> {
    await this.findPage(websiteId, pageId);
    const uploads = await this.uploads.find({
      where: { pageId },
      order: { createdAt: 'DESC' },
      take: 50,
    });
    return uploads.map((upload) => UploadResponseDTO.from(upload));
  }

  /** The upload of that page with this id, if recorded. The id of another page is refused. */
  private async findUpload(uploadId: string, pageId: number) {
    const upload = await this.uploads.findOneBy({ id: uploadId });
    if (upload && upload.pageId !== pageId) {
      throw new ConflictException('This upload id was already used for another page.');
    }
    return upload;
  }

  /** An AMS page of that website, neither removed nor archived. */
  private async findPage(websiteId: number, pageId: number): Promise<TargetPage> {
    const [page] = await this.dataSource.query(
      `SELECT p.url, w.institution_id AS "institutionId", w.directories_ids AS "directoryIds"
       FROM pages p
       INNER JOIN page_contexts pc ON pc.page_id = p.id AND pc.context_id = $3
       INNER JOIN v_institution_websites w ON w.website_id = p.website_id
       WHERE p.id = $1 AND p.website_id = $2
         AND p.deleted_at IS NULL AND p.archived_at IS NULL`,
      [pageId, websiteId, ContextMap[ContextEnum.AMS]],
    );
    if (!page) throw new NotFoundException(`Page with ID ${pageId} not found`);
    return page;
  }

  /** A file that is not accepted is removed. */
  private async checkFile(s3Path: string, pageUrl: string): Promise<void> {
    const file = await this.storage.open(s3Path);
    if (!file) throw new BadRequestException('The file was not received.');

    try {
      if (file.size > MAX_REPORT_BYTES) throw new BadRequestException('The file is too large.');
      const { metadata } = await readReportHead(file.start);
      checkReport(metadata, pageUrl);
    } catch (error) {
      if (error instanceof BadRequestException) await this.storage.delete(s3Path);
      throw error;
    } finally {
      file.start.destroy();
    }
  }
}
