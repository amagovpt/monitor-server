import { Controller, Get, Post, HttpCode, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CurrentUser } from 'src/core/authorization/decorators/current-user.decorator';
import { AuthenticatedUser } from '../authentication/interfaces/types';
import { BoardAccessService } from './board/board-access.service';
import { boardRoute } from './board/board.module';
import { QueueMetricsService } from './queue-metrics.service';
import { RoleSlug } from '../authentication/interfaces/types';
import { Protected } from 'src/core/authorization/decorators/protected.decorator';
import { AMS_ROLE_MANAGER, AMS_ROLE_VIEWER } from 'src/core/authorization/policies/role.policies';
import { BoardAccessResponseDTO } from './dto/board-access-response.dto';
import { QueueMetricsResponseDTO } from './dto/queue-metrics-response.dto';
import { QueueDocs } from './queue.swagger';

@QueueDocs.controller()
@Controller('queues')
export class QueuesController {
  constructor(
    private readonly queueMetricsService: QueueMetricsService,
    private readonly boardAccess: BoardAccessService,
    private readonly config: ConfigService,
  ) {}

  /**
   * POST /queues/board-access
   * A single-use link, valid for 30 seconds, that opens the queue dashboard in the browser.
   */
  @QueueDocs.openBoard()
  @Post('board-access')
  @HttpCode(HttpStatus.OK)
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_MANAGER,
  })
  async openBoard(@CurrentUser() user: AuthenticatedUser): Promise<BoardAccessResponseDTO> {
    const ticket = await this.boardAccess.createTicket(user.id);
    return { url: `${boardRoute(this.config)}/enter?ticket=${ticket}` };
  }

  /**
   * GET /queues/metrics
   * Avaliações em espera, em curso e com erro: AMS, MyMonitor e avaliação trimestral.
   */
  @QueueDocs.getMetrics()
  @Get('metrics')
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_VIEWER,
  })
  async getMetrics(): Promise<QueueMetricsResponseDTO> {
    return await this.queueMetricsService.getEvaluationMetrics();
  }
}
