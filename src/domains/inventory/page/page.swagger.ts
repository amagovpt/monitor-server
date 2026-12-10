import { applyDecorators } from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiParam,
  ApiBody,
  ApiConsumes,
  ApiExtraModels,
  getSchemaPath,
} from '@nestjs/swagger';
import { PageWithEvaluationDTO } from './dto/response/page-with-evaluation.dto';
import { PageDetailDTO } from './dto/response/page-detail.dto';
import { UpdatePageContextDto } from './dto/update.page-context.dto';
import { CreatePageDto } from './dto/create-page.dto';
import { DeletePagesDto } from './dto/delete-page.dto';

export const PageDocs = {
  controller: () =>
    // Bearer auth, 401 and 403 come from @Protected on each route
    applyDecorators(ApiTags('Pages')),

  find: () =>
    applyDecorators(
      ApiOperation({
        summary: 'List pages filtered by context',
        description:
          'Returns a paginated list of pages according to the provided filters, sorting and the contexts the user is authorized for. Each page comes with its most recent evaluation, or `null` when it was never evaluated. Deleted pages are never listed; archived ones are left out unless `archived` is requested.',
      }),
      ApiExtraModels(PageWithEvaluationDTO),
      ApiResponse({
        status: 200,
        description: 'Paginated list of pages retrieved successfully',
        schema: {
          type: 'object',
          properties: {
            data: { type: 'array', items: { $ref: getSchemaPath(PageWithEvaluationDTO) } },
            pagination: {
              type: 'object',
              properties: {
                totalItems: { type: 'number' },
                itemCount: { type: 'number' },
                itemsPerPage: { type: 'number' },
                totalPages: { type: 'number' },
                currentPage: { type: 'number' },
              },
            },
          },
        },
      }),
      ApiResponse({ status: 400, description: 'Invalid query parameters' }),
    ),

  findOne: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Get details of a specific page of a website',
        description: 'Requires read permission on the website in OpenFGA (`website:can_view`).',
      }),
      ApiParam({
        name: 'websiteId',
        type: Number,
        required: true,
        description: 'ID of the owning website',
        example: 10,
      }),
      ApiParam({
        name: 'pageId',
        type: Number,
        required: true,
        description: 'ID of the page',
        example: 42,
      }),
      ApiResponse({
        status: 200,
        description: 'Page retrieved successfully, with the score of its latest evaluation',
        type: PageDetailDTO,
      }),
      ApiResponse({ status: 404, description: 'Page or website not found' }),
    ),

  create: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Create pages on a website',
        description:
          'Creates the pages in the context of the user role. The website is taken from the path only: sending `websiteId` in the body is rejected. Existing pages are reused (and restored if soft deleted). Requires edit permission on the website in OpenFGA (`website:can_edit`).',
      }),
      ApiParam({
        name: 'websiteId',
        type: Number,
        required: true,
        description: 'ID of the website where the pages will be created',
        example: 10,
      }),
      ApiBody({
        type: CreatePageDto,
        examples: {
          pages: {
            summary: 'URLs of the website',
            value: { pagesUrl: ['https://example.com/', 'https://example.com/contacts'] },
          },
        },
      }),
      ApiResponse({ status: 201, description: 'Pages created successfully (empty response)' }),
      ApiResponse({
        status: 400,
        description:
          'Invalid payload, unknown property, or URL that does not belong to the website',
      }),
      ApiResponse({ status: 403, description: 'No permission to edit the website' }),
      ApiResponse({ status: 404, description: 'Website not found' }),
      ApiResponse({ status: 422, description: 'The website has an invalid URL configured' }),
    ),

  createFromSitemap: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Create pages on a website from a sitemap file',
        description:
          'Receives a sitemap (xml) or txt file (one URL per line) and creates the pages on the website. Requires edit permission on the website in OpenFGA (`website:can_edit`).',
      }),
      ApiConsumes('multipart/form-data'),
      ApiParam({
        name: 'websiteId',
        type: Number,
        required: true,
        description: 'ID of the website where the pages will be created',
        example: 10,
      }),
      ApiBody({
        required: true,
        description: 'Sitemap (xml) or txt file sent in the multipart field `file` (max 5MB)',
        schema: {
          type: 'object',
          required: ['file'],
          properties: {
            file: {
              type: 'string',
              format: 'binary',
              description: 'Sitemap (.xml) or text (.txt) file',
            },
          },
        },
      }),
      ApiResponse({
        status: 201,
        description:
          'Report of the import. `imported` counts the URLs kept after filtering (pages that already existed are included); `skipped` counts the URLs left out.',
        schema: {
          type: 'object',
          properties: {
            totalInFile: { type: 'number', example: 120 },
            imported: { type: 'number', example: 100 },
            skipped: {
              type: 'object',
              properties: {
                otherOrigin: { type: 'number', example: 5 },
                invalid: { type: 'number', example: 3 },
                duplicates: { type: 'number', example: 12 },
              },
            },
          },
        },
      }),
      ApiResponse({
        status: 400,
        description:
          'File missing, invalid file type, invalid sitemap content or sitemap index (not supported)',
      }),
      ApiResponse({ status: 404, description: 'Website not found' }),
      ApiResponse({ status: 413, description: 'File larger than 5MB' }),
      ApiResponse({ status: 422, description: 'The website has an invalid URL configured' }),
    ),

  bulkDelete: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Bulk remove pages or detach contexts',
        description:
          'Removes the context allocation associated with the user role, for pages of any website. A page left with no context is permanently deleted when it has no evaluations, and soft deleted when it has. IDs that are unknown, already deleted or outside the context of the user are ignored.',
      }),
      ApiBody({ type: DeletePagesDto }),
      ApiResponse({
        status: 200,
        description: 'Pages processed/removed successfully (empty response)',
      }),
      ApiResponse({
        status: 400,
        description: 'User role has no associated context or invalid payload',
      }),
    ),

  bulkDeleteFromWebsite: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Bulk remove pages of a website',
        description:
          'Removes the pages from the context of the user role. A page left with no context is permanently deleted when it has no evaluations, and soft deleted when it has. Page IDs that do not belong to the website are ignored. Always requires manage permission on the website in OpenFGA (`website:can_manage`), also for who has `role:ams can_manage_users`.',
      }),
      ApiParam({
        name: 'websiteId',
        type: Number,
        required: true,
        description: 'ID of the owning website',
        example: 10,
      }),
      ApiBody({ type: DeletePagesDto }),
      ApiResponse({
        status: 200,
        description: 'Pages processed/removed successfully (empty response)',
      }),
      ApiResponse({ status: 400, description: 'Invalid website ID or payload' }),
      ApiResponse({ status: 403, description: 'No permission to manage the website' }),
    ),

  changePageContext: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Change the contexts assigned to a set of pages',
        description:
          'Replaces the contexts of the provided pages by the given ones: contexts not listed are removed, and at least one must be given.',
      }),
      ApiBody({
        type: UpdatePageContextDto,
        description: 'The pageIds and the new contexts (at least one)',
      }),
      ApiResponse({
        status: 201,
        description: 'Contexts updated successfully (empty response)',
      }),
      ApiResponse({ status: 400, description: 'Invalid context or page data' }),
    ),

  toggleObservatoryStatus: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Toggle the Observatory status of a page',
        description:
          'Flips the Observatory flag of the page of the website. Only a page that is not deleted and has an AMS context can be changed.',
      }),
      ApiParam({
        name: 'websiteId',
        type: Number,
        required: true,
        description: 'ID of the owning website',
        example: 10,
      }),
      ApiParam({
        name: 'pageId',
        type: Number,
        required: true,
        description: 'ID of the page',
        example: 42,
      }),
      ApiResponse({
        status: 201,
        description: 'Observatory status toggled (empty response)',
      }),
      ApiResponse({ status: 400, description: 'Invalid website or page ID' }),
      ApiResponse({
        status: 404,
        description:
          'Page not found: it does not exist, belongs to another website, is deleted or has no AMS context',
      }),
    ),
};
