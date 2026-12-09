import { applyDecorators } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ContextEnum } from './context.enum';
import { ContextDTO } from './dto/context.dto';

export const ContextDocs = {
  controller: () =>
    applyDecorators(
      ApiTags('contexts'),
      ApiBearerAuth(),
      ApiResponse({ status: 401, description: 'Unauthorized' }),
      ApiResponse({ status: 403, description: 'Forbidden (Insufficient permissions)' }),
    ),

  getAllContexts: () =>
    applyDecorators(
      ApiOperation({ summary: 'List the contexts' }),
      ApiResponse({ status: 200, description: 'The contexts', type: [ContextDTO] }),
    ),

  getContextByCode: () =>
    applyDecorators(
      ApiOperation({ summary: 'Get a context by its code' }),
      ApiParam({ name: 'code', enum: ContextEnum, description: 'Code of the context' }),
      ApiResponse({ status: 200, description: 'The context', type: ContextDTO }),
      ApiResponse({ status: 400, description: 'The code is not a context' }),
      ApiResponse({ status: 404, description: 'Context not found' }),
    ),
};
