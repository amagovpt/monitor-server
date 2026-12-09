import { applyDecorators } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CancelEvaluationsResponseDTO } from './dto/cancel-evaluations-response.dto';
import { CancelTargetsResponseDTO } from './dto/evaluation-cancel-targets.dto';
import { EvaluationQueueGroup } from './evaluation-cancellation.service';

const queue = ApiParam({
  name: 'queue',
  enum: EvaluationQueueGroup,
  description: 'The AMS, Monitor or quarterly evaluation queue',
});

export const EvaluationCancellationDocs = {
  controller: () =>
    applyDecorators(
      ApiTags('evaluations'),
      ApiBearerAuth(),
      ApiResponse({ status: 401, description: 'Unauthorized' }),
      ApiResponse({ status: 403, description: 'Forbidden (Insufficient permissions)' }),
    ),

  cancel: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Cancel the evaluations of a queue that have not started',
        description:
          'The ones already running, or waiting for a retry, finish. For the quarterly queue, the global evaluation is cancelled too. Safe to repeat.',
      }),
      queue,
      ApiResponse({
        status: 200,
        description: 'How many evaluations were removed',
        type: CancelEvaluationsResponseDTO,
      }),
      ApiResponse({ status: 400, description: 'The queue is not ams, monitor or quarterly' }),
    ),

  cancelTargets: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Cancel the evaluations of some targets that have not started',
        description:
          'The targets are directories, institutions, tags, websites or pages, with the websites chosen as when the evaluation was asked for. The jobs of their websites and pages are removed, and the pages go back to their status. A job that already started is left to finish and is counted in `running`. Safe to repeat.',
      }),
      queue,
      ApiResponse({
        status: 200,
        description: 'The jobs removed, and the ones left running',
        type: CancelTargetsResponseDTO,
      }),
      ApiResponse({
        status: 400,
        description: 'Unknown queue, an invalid triggerType, or no targetIds',
      }),
    ),
};
