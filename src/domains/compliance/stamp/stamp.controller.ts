import {
  Controller,
  Get,
  Put,
  Body,
  Param,
  ParseIntPipe,
  HttpStatus,
  HttpCode,
} from '@nestjs/common';
import { WebsiteStampService } from './stamp.service';
import { UpdateStampDto } from './dto/update-stamp.dto';
import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { CurrentUser } from 'src/core/authorization/decorators/current-user.decorator';
import { StampDocs } from './stamp.swagger';
import { Protected } from 'src/core/authorization/decorators/protected.decorator';
import { AMS_ROLE_EDITOR, AMS_ROLE_VIEWER } from 'src/core/authorization/policies/role.policies';
import { StampResponseDTO } from './dto/stamp-response.dto';

@StampDocs.controller()
@Controller('websites/:websiteId/stamp')
export class WebsiteStampController {
  constructor(private readonly stampService: WebsiteStampService) {}

  @StampDocs.getStamp()
  @Get()
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_VIEWER,
  })
  async getStamp(
    @Param('websiteId', ParseIntPipe) websiteId: number,
  ): Promise<StampResponseDTO | null> {
    return this.stampService.getStampByWebsiteId(websiteId);
  }

  @StampDocs.upsertStamp()
  @Put()
  @HttpCode(HttpStatus.OK)
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_EDITOR,
  })
  async upsertStamp(
    @CurrentUser() user: AuthenticatedUser,
    @Param('websiteId', ParseIntPipe) websiteId: number,
    @Body() dto: UpdateStampDto,
  ): Promise<StampResponseDTO> {
    return this.stampService.upsertStamp(websiteId, dto.stampLevel, dto.dateStamp, user.id);
  }
}
