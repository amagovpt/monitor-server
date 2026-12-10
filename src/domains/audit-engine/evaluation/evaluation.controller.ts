import {
  Controller,
  Post,
  Get,
  UseGuards,
  Param,
  UseInterceptors,
  Res,
  Body,
  Query,
  StreamableFile,
  ParseIntPipe,
  Delete,
} from '@nestjs/common';
import { EvaluationService } from './evaluation.service';
import { LoggingInterceptor } from 'src/core/log/log.interceptor';
import { CurrentUser } from 'src/core/authorization/decorators/current-user.decorator';
import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { EvaluationDocs } from './evaluation.swagger';
import { EvaluationQueryDTO } from './dto/request/evaluation-request.dto';
import { Response } from 'express';
import { ContextFilterGuard } from 'src/core/authorization/guards/context.guard';
import { EvaluationTriggerDTO } from './dto/request/evaluation-trigger.dto';
import { EvaluationDTO } from './dto/response/evaluation.dto';
import { EvaluationListResponseDTO } from './dto/response/evaluation-list-response.dto';
import { Protected } from 'src/core/authorization/decorators/protected.decorator';
import { WEBSITE_MANAGER, WEBSITE_VIEWER } from 'src/core/authorization/policies/website.policies';

@EvaluationDocs.controller()
@Controller('evaluations/')
@UseInterceptors(LoggingInterceptor)
export class EvaluationController {
  constructor(private readonly evaluationService: EvaluationService) {}

  @EvaluationDocs.findAllFromPage()
  @UseGuards(ContextFilterGuard)
  @Get('website/:websiteId/page/:pageId')
  @Protected({
    roles: [RoleSlug.ADMIN, RoleSlug.MONITOR],
    fga: WEBSITE_VIEWER,
  })
  async findAllFromPage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('websiteId', ParseIntPipe) websiteId: number,
    @Param('pageId', ParseIntPipe) pageId: number,
    @Query() query: EvaluationQueryDTO,
  ): Promise<EvaluationListResponseDTO> {
    return await this.evaluationService.getEvaluations(websiteId, pageId, { user }, query);
  }

  @EvaluationDocs.findOne()
  @Get('website/:websiteId/page/:pageId/evaluation/:evaluationId')
  @Protected({
    roles: [RoleSlug.ADMIN, RoleSlug.MONITOR],
    fga: WEBSITE_VIEWER,
  })
  async findOne(
    @Param('websiteId', ParseIntPipe) websiteId: number,
    @Param('pageId', ParseIntPipe) pageId: number,
    @Param('evaluationId', ParseIntPipe) evaluationId: number,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<EvaluationDTO> {
    const securityContext = { user: user };
    return await this.evaluationService.getEvaluationById(
      websiteId,
      pageId,
      evaluationId,
      securityContext,
    );
  }

  @EvaluationDocs.getEvaluationNodes()
  @Get('website/:websiteId/page/:pageId/evaluation/:evaluationId/nodes')
  @Protected({
    roles: [RoleSlug.ADMIN, RoleSlug.MONITOR],
    fga: WEBSITE_VIEWER,
  })
  async getEvaluationNodes(
    @Param('websiteId', ParseIntPipe) websiteId: number,
    @Param('pageId', ParseIntPipe) pageId: number,
    @Param('evaluationId', ParseIntPipe) evaluationId: number,
    @Res({ passthrough: true }) res: Response,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<StreamableFile> {
    const securityContext = { user: user };
    const fileStream = await this.evaluationService.getEvaluationResultJson(
      websiteId,
      pageId,
      evaluationId,
      securityContext,
    );
    res.set({
      'Content-Type': 'application/json',
      'Content-Encoding': 'gzip',
      'Content-Disposition': 'inline',
    });

    return new StreamableFile(fileStream);
  }

  @EvaluationDocs.getEvaluationHtml()
  @Get('website/:websiteId/page/:pageId/evaluation/:evaluationId/html')
  @Protected({
    roles: [RoleSlug.ADMIN, RoleSlug.MONITOR],
    fga: WEBSITE_VIEWER,
  })
  async getEvaluationHtml(
    @Param('websiteId', ParseIntPipe) websiteId: number,
    @Param('pageId', ParseIntPipe) pageId: number,
    @Param('evaluationId', ParseIntPipe) evaluationId: number,
    @Res({ passthrough: true }) res: Response,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<StreamableFile> {
    const securityContext = { user: user };
    const fileStream = await this.evaluationService.getEvaluationHtml(
      websiteId,
      pageId,
      evaluationId,
      securityContext,
    );
    res.set({
      'Content-Type': 'text/html',
      'Content-Encoding': 'gzip',
      'Content-Disposition': 'inline',
    });

    return new StreamableFile(fileStream);
  }

  @EvaluationDocs.evaluate()
  @Post('')
  @Protected({
    roles: [RoleSlug.ADMIN, RoleSlug.MONITOR],
  })
  async evaluate(
    @CurrentUser() user: AuthenticatedUser,
    @Body() evaluationTriggerDTO: EvaluationTriggerDTO,
  ): Promise<void> {
    const securityContext = { user: user };
    await this.evaluationService.evaluate(
      evaluationTriggerDTO.triggerType,
      evaluationTriggerDTO.targetIds ?? [],
      securityContext,
    );
  }

  @EvaluationDocs.deleteEvaluation()
  @Delete('website/:websiteId/page/:pageId/evaluation/:evaluationId')
  @Protected({
    roles: [RoleSlug.ADMIN, RoleSlug.MONITOR],
    fga: WEBSITE_MANAGER,
  })
  async deleteEvaluation(
    @Param('websiteId', ParseIntPipe) websiteId: number,
    @Param('pageId', ParseIntPipe) pageId: number,
    @Param('evaluationId', ParseIntPipe) evaluationId: number,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    const securityContext = { user: user };
    await this.evaluationService.deleteEvaluation(websiteId, pageId, evaluationId, securityContext);
  }

  @EvaluationDocs.deleteFrozenEvaluation()
  @Delete('website/:websiteId/page/:pageId/evaluation/:evaluationId/frozen')
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: WEBSITE_MANAGER,
    destructive: true,
  })
  async deleteFrozenEvaluation(
    @Param('websiteId', ParseIntPipe) websiteId: number,
    @Param('pageId', ParseIntPipe) pageId: number,
    @Param('evaluationId', ParseIntPipe) evaluationId: number,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    const securityContext = { user: user };

    await this.evaluationService.deleteFrozenEvaluation(websiteId, pageId, evaluationId, securityContext);
  }
}
