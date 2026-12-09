import { applyDecorators } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { BoardAccessResponseDTO } from './dto/board-access-response.dto';
import { QueueMetricsResponseDTO } from './dto/queue-metrics-response.dto';

export const QueueDocs = {
  controller: () =>
    applyDecorators(
      ApiTags('queues'),
      ApiBearerAuth(),
      ApiResponse({ status: 401, description: 'Unauthorized' }),
      ApiResponse({ status: 403, description: 'Forbidden (Insufficient permissions)' }),
    ),

  openBoard: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Get a link to open the queue dashboard',
        description: 'The link can be used once and is valid for 30 seconds.',
      }),
      ApiResponse({
        status: 200,
        description: 'The link to the dashboard',
        type: BoardAccessResponseDTO,
      }),
    ),

  getMetrics: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Evaluations waiting, running and in error',
        description:
          'For each of the AMS, Monitor and quarterly evaluation queues: how many are waiting, running, and in the dead letter queue.',
      }),
      ApiResponse({
        status: 200,
        description: 'The counts of each queue',
        type: QueueMetricsResponseDTO,
      }),
    ),
};
