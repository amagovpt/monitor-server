import { Body, Controller, HttpCode, HttpStatus, Param, ParseEnumPipe, Post } from '@nestjs/common';

import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { CurrentUser } from 'src/core/authorization/decorators/current-user.decorator';
import { Protected } from 'src/core/authorization/decorators/protected.decorator';
import { AMS_ROLE_MANAGER } from 'src/core/authorization/policies/role.policies';
import {
  EvaluationCancellationService,
  EvaluationQueueGroup,
} from './evaluation-cancellation.service';
import { CancelEvaluationsResponseDTO } from './dto/cancel-evaluations-response.dto';
import {
  CancelTargetsResponseDTO,
  EvaluationCancelTargetsDTO,
} from './dto/evaluation-cancel-targets.dto';
import { EvaluationCancellationDocs } from './evaluation-cancellation.swagger';

@EvaluationCancellationDocs.controller()
@Controller('queues/evaluations')
export class EvaluationCancellationController {
  constructor(private readonly cancellation: EvaluationCancellationService) {}

  /**
   * POST /queues/evaluations/:queue/cancel — queue: ams, monitor or quarterly
   * Cancels every evaluation of the queue that has not started.
   */
  @EvaluationCancellationDocs.cancel()
  @Post(':queue/cancel')
  @HttpCode(HttpStatus.OK)
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_MANAGER,
  })
  cancel(
    @Param('queue', new ParseEnumPipe(EvaluationQueueGroup)) queue: EvaluationQueueGroup,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<CancelEvaluationsResponseDTO> {
    return this.cancellation.cancel(queue, user.id);
  }

  /**
   * POST /queues/evaluations/:queue/cancel-targets
   * Cancels the evaluations of some directories, institutions, tags, websites or pages
   * that have not started. The ones already running finish.
   */
  @EvaluationCancellationDocs.cancelTargets()
  @Post(':queue/cancel-targets')
  @HttpCode(HttpStatus.OK)
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_MANAGER,
  })
  cancelTargets(
    @Param('queue', new ParseEnumPipe(EvaluationQueueGroup)) queue: EvaluationQueueGroup,
    @Body() body: EvaluationCancelTargetsDTO,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<CancelTargetsResponseDTO> {
    return this.cancellation.cancelTargets(queue, body.triggerType, body.targetIds, user.id);
  }
}
