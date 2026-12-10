import { applyDecorators } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { UploadResponseDTO } from './dto/upload-response.dto';
import { UploadUrlResponseDTO } from './dto/upload-url-response.dto';

const pageParams = [
  ApiParam({ name: 'websiteId', type: Number, description: 'Id of the website' }),
  ApiParam({ name: 'pageId', type: Number, description: 'Id of the page' }),
];

const pageNotFound = ApiResponse({
  status: 404,
  description: 'The page does not exist in that website, is archived or is not an AMS page',
});

export const EvaluationUploadDocs = {
  controller: () =>
    applyDecorators(
      ApiTags('evaluations'),
      ApiBearerAuth(),
      ApiResponse({ status: 401, description: 'Unauthorized' }),
      ApiResponse({ status: 403, description: 'Forbidden (no permission on the website)' }),
    ),

  requestUploadUrl: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Get a URL to put a report of the AccessMonitor extension in',
        description:
          'Step 1. Then PUT the file to `url` and confirm it. With the same Idempotency-Key a repeated request gets the same upload id.',
      }),
      ...pageParams,
      ApiHeader({ name: 'Idempotency-Key', required: false, description: 'UUID, one per file' }),
      ApiResponse({
        status: 201,
        description: 'The upload id and the URL',
        type: UploadUrlResponseDTO,
      }),
      ApiResponse({ status: 400, description: 'The Idempotency-Key is not a UUID' }),
      pageNotFound,
      ApiResponse({ status: 409, description: 'The key was already used for another page' }),
    ),

  confirmUpload: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Confirm that the report was sent, to have it evaluated',
        description:
          'Safe to repeat. The file is checked here, and removed if refused. After the 202 it is validated fully, and the evaluation can still end FAILED.',
      }),
      ...pageParams,
      ApiParam({ name: 'uploadId', type: String, format: 'uuid', description: 'Id of the upload' }),
      ApiResponse({ status: 202, description: 'The upload', type: UploadResponseDTO }),
      ApiResponse({
        status: 400,
        description:
          'File not received, too large (over 15 MB), not a report of the extension, for another URL, with an invalid or future date, or not of the current quarter',
      }),
      pageNotFound,
      ApiResponse({ status: 409, description: 'The upload id was already used for another page' }),
    ),

  listPageUploads: () =>
    applyDecorators(
      ApiOperation({
        summary: 'The reports uploaded for a page, and what became of them',
        description: 'The 50 most recent, newest first.',
      }),
      ...pageParams,
      ApiResponse({ status: 200, description: 'The uploads', type: [UploadResponseDTO] }),
      pageNotFound,
    ),
};
