import { applyDecorators, HttpCode } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags, ApiBasicAuth, ApiParam } from '@nestjs/swagger';
import { InstitutionResponseDTO } from './dto/institution-response.dto';

export const InstitutionDocs = {
  controller: () =>
    applyDecorators(
      ApiTags('institution'),
      ApiBasicAuth(),
      ApiResponse({ status: 403, description: 'Forbidden' }),
    ),

  findAllPaged: () =>
    applyDecorators(
      ApiOperation({
        summary: 'List institutions with pagination, sorting and search filters',
      }),
      ApiResponse({
        status: 200,
        description: 'Paginated list of institutions retrieved successfully',
        type: [InstitutionResponseDTO],
      }),
      ApiResponse({ status: 400, description: 'Invalid query parameters' }),
      HttpCode(200),
    ),

  info: () =>
    applyDecorators(
      ApiOperation({ summary: 'Find institution info by id' }),
      ApiParam({
        name: 'institutionId',
        type: Number,
        required: true,
        description: 'Unique identifier of the institution',
      }),
      ApiResponse({
        status: 200,
        description: 'Institution retrieved successfully',
        type: InstitutionResponseDTO,
      }),
      ApiResponse({ status: 400, description: 'Invalid institution ID' }),
      ApiResponse({ status: 404, description: 'Institution not found' }),
      HttpCode(200),
    ),

  create: () =>
    applyDecorators(
      ApiOperation({ summary: 'Create a new institution' }),
      ApiResponse({
        status: 201,
        description: 'A new institution was created',
        type: InstitutionResponseDTO,
      }),
      ApiResponse({ status: 400, description: 'Invalid request payload' }),
      HttpCode(201),
    ),

  update: () =>
    applyDecorators(
      ApiOperation({ summary: 'Update a specific institution' }),
      ApiParam({
        name: 'institutionId',
        type: Number,
        required: true,
        description: 'Unique identifier of the institution',
      }),
      ApiResponse({
        status: 200,
        description: 'The updated institution',
        type: InstitutionResponseDTO,
      }),
      ApiResponse({ status: 400, description: 'Invalid request payload' }),
      ApiResponse({ status: 404, description: 'Institution not found' }),
      HttpCode(200),
    ),

  delete: () =>
    applyDecorators(
      ApiOperation({ summary: 'Delete a specific institution' }),
      ApiResponse({ status: 200, description: 'The institution was deleted' }),
      ApiResponse({ status: 400, description: 'Invalid request payload' }),
      HttpCode(200),
    ),
};
