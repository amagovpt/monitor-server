import { applyDecorators } from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiBody,
  ApiBearerAuth,
  ApiHeader,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';

import { EvaluationQueryDTO } from './dto/request/evaluation-request.dto';
import { EvaluationTriggerDTO } from './dto/request/evaluation-trigger.dto';
import { EvaluationDTO } from './dto/response/evaluation.dto';
import { EvaluationListResponseDTO } from './dto/response/evaluation-list-response.dto';

export const EvaluationDocs = {
  controller: () =>
    applyDecorators(
      ApiBearerAuth(),
      ApiTags('evaluations'),
      ApiResponse({ status: 403, description: 'Forbidden' }),
    ),

  findAllFromPage: () =>
    applyDecorators(
      ApiOperation({ summary: 'Get all evaluations that you are authorized to view' }),
      ApiParam({ name: 'websiteId', type: Number, description: 'Website identifier' }),
      ApiParam({ name: 'pageId', type: Number, description: 'Page identifier' }),
      ApiQuery({ type: EvaluationQueryDTO }),
      ApiResponse({
        status: 200,
        description: 'Evaluations retrieved successfully',
        type: EvaluationListResponseDTO,
      }),
      ApiResponse({ status: 400, description: 'Invalid identifier or query' }),
    ),

  findOne: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Get a specific evaluation result',
      }),
      ApiParam({ name: 'websiteId', type: Number, description: 'Website identifier' }),
      ApiParam({ name: 'pageId', type: Number, description: 'Page identifier' }),
      ApiParam({ name: 'evaluationId', type: Number, description: 'Evaluation identifier' }),
      ApiResponse({
        status: 200,
        description: 'Evaluation retrieved successfully',
        type: EvaluationDTO,
      }),
      ApiResponse({ status: 400, description: 'Invalid identifier' }),
      ApiResponse({ status: 404, description: 'Evaluation not found' }),
    ),

  getEvaluationNodes: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Get the nodes of an evaluation',
        description: 'Streams the evaluation result as a gzipped JSON payload.',
      }),
      ApiParam({ name: 'websiteId', type: Number, description: 'Website identifier' }),
      ApiParam({ name: 'pageId', type: Number, description: 'Page identifier' }),
      ApiParam({ name: 'evaluationId', type: Number, description: 'Evaluation identifier' }),
      ApiResponse({
        status: 200,
        description: 'Evaluation nodes streamed successfully',
        content: { 'application/json': { schema: { type: 'object' } } },
      }),
      ApiResponse({ status: 400, description: 'Invalid identifier' }),
      ApiResponse({ status: 404, description: 'Evaluation not found' }),
    ),

  getEvaluationHtml: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Get the HTML report of an evaluation',
        description: 'Streams the evaluation report as a gzipped HTML document.',
      }),
      ApiParam({ name: 'websiteId', type: Number, description: 'Website identifier' }),
      ApiParam({ name: 'pageId', type: Number, description: 'Page identifier' }),
      ApiParam({ name: 'evaluationId', type: Number, description: 'Evaluation identifier' }),
      ApiResponse({
        status: 200,
        description: 'Evaluation HTML streamed successfully',
        content: { 'text/html': { schema: { type: 'string' } } },
      }),
      ApiResponse({ status: 400, description: 'Invalid identifier' }),
      ApiResponse({ status: 404, description: 'Evaluation not found' }),
    ),

  evaluate: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Trigger an evaluation for the given targets',
        description:
          'targetIds is required, with at least one id, for every trigger type except GLOBAL.',
      }),
      ApiBody({ type: EvaluationTriggerDTO }),
      ApiResponse({
        status: 201,
        description: 'Evaluation triggered successfully',
      }),
      ApiResponse({ status: 400, description: 'Unknown triggerType, or targetIds missing or invalid' }),
    ),

  deleteEvaluation: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Delete a specific evaluation',
      }),
      ApiParam({ name: 'websiteId', type: Number, description: 'Website identifier' }),
      ApiParam({ name: 'pageId', type: Number, description: 'Page identifier' }),
      ApiParam({ name: 'evaluationId', type: Number, description: 'Evaluation identifier' }),
      ApiResponse({
        status: 200,
        description: 'Evaluation deleted successfully',
      }),
      ApiResponse({
        status: 400,
        description: 'Invalid identifier, or the evaluation is frozen (use the frozen route)',
      }),
      ApiResponse({ status: 404, description: 'Evaluation not found' }),
    ),

  deleteFrozenEvaluation: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Delete a frozen evaluation with a valid challenge key',
      }),
      ApiParam({ name: 'websiteId', type: Number, description: 'Website identifier' }),
      ApiParam({ name: 'pageId', type: Number, description: 'Page identifier' }),
      ApiParam({ name: 'evaluationId', type: Number, description: 'Evaluation identifier' }),
      ApiHeader({
        name: 'X-Confirmation-Code',
        required: false,
        description:
          'Code from the X-Destruction-Challenge header of the 428 response. Without it the request only asks for a challenge',
      }),
      ApiResponse({
        status: 200,
        description: 'Frozen evaluation deleted successfully',
      }),
      ApiResponse({
        status: 428,
        description:
          'Confirmation required: the code is in the X-Destruction-Challenge header and is valid for X-Challenge-Expires-In seconds',
      }),
      ApiResponse({ status: 410, description: 'Challenge expired, used or never requested' }),
      ApiResponse({ status: 422, description: 'Invalid confirmation code' }),
      ApiResponse({
        status: 400,
        description: 'Invalid identifier, or the evaluation is not frozen',
      }),
      ApiResponse({ status: 404, description: 'Evaluation not found' }),
    ),
};
