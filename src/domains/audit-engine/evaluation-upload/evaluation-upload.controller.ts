import {
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';

import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { CurrentUser } from 'src/core/authorization/decorators/current-user.decorator';
import { Protected } from 'src/core/authorization/decorators/protected.decorator';
import { UploadResponseDTO } from './dto/upload-response.dto';
import { UploadUrlResponseDTO } from './dto/upload-url-response.dto';
import { EvaluationUploadDocs } from './evaluation-upload.swagger';
import { EvaluationUploadService } from './evaluation-upload.service';
import { WEBSITE_EDITOR, WEBSITE_VIEWER } from 'src/core/authorization/policies/website.policies';

@EvaluationUploadDocs.controller()
@Controller('evaluations/website/:websiteId/page/:pageId/uploads')
export class EvaluationUploadController {
  constructor(private readonly uploads: EvaluationUploadService) {}

  @EvaluationUploadDocs.requestUploadUrl()
  @Post()
  @Protected({ roles: [RoleSlug.ADMIN], fga: WEBSITE_EDITOR })
  requestUploadUrl(
    @Param('websiteId', ParseIntPipe) website: number,
    @Param('pageId', ParseIntPipe) page: number,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<UploadUrlResponseDTO> {
    return this.uploads.requestUpload(website, page, idempotencyKey);
  }

  @EvaluationUploadDocs.confirmUpload()
  @Post(':uploadId/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @Protected({ roles: [RoleSlug.ADMIN], fga: WEBSITE_EDITOR })
  confirmUpload(
    @CurrentUser() user: AuthenticatedUser,
    @Param('websiteId', ParseIntPipe) website: number,
    @Param('pageId', ParseIntPipe) page: number,
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
  ): Promise<UploadResponseDTO> {
    return this.uploads.confirmUpload(website, page, uploadId.toLowerCase(), user.id);
  }

  @EvaluationUploadDocs.listPageUploads()
  @Get()
  @Protected({ roles: [RoleSlug.ADMIN], fga: WEBSITE_VIEWER })
  listPageUploads(
    @Param('websiteId', ParseIntPipe) website: number,
    @Param('pageId', ParseIntPipe) page: number,
  ): Promise<UploadResponseDTO[]> {
    return this.uploads.listPageUploads(website, page);
  }
}
