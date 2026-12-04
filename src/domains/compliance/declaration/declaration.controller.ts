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
import { WebsiteDeclarationService } from './declaration.service';
import { UpdateDeclarationDto } from './dto/update-declaration.dto';
import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { CurrentUser } from 'src/core/authorization/decorators/current-user.decorator';
import { DeclarationDocs } from './declaration.swagger';
import { Protected } from 'src/core/authorization/decorators/protected.decorator';
import { AMS_ROLE_EDITOR, AMS_ROLE_VIEWER } from 'src/core/authorization/policies/role.policies';
import { DeclarationResponseDTO } from './dto/declaration-response.dto';

@DeclarationDocs.controller()
@Controller('websites/:websiteId/declaration')
export class WebsiteDeclarationController {
  constructor(private readonly declarationService: WebsiteDeclarationService) {}

  @DeclarationDocs.getDeclaration()
  @Get('')
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_VIEWER,
  })
  async getDeclaration(
    @Param('websiteId', ParseIntPipe) websiteId: number,
  ): Promise<DeclarationResponseDTO | null> {
    return this.declarationService.getDeclarationByWebsiteId(websiteId);
  }

  @DeclarationDocs.upsertDeclaration()
  @Put()
  @HttpCode(HttpStatus.OK)
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_EDITOR,
  })
  async upsertDeclaration(
    @CurrentUser() user: AuthenticatedUser,
    @Param('websiteId', ParseIntPipe) websiteId: number,
    @Body() dto: UpdateDeclarationDto,
  ): Promise<DeclarationResponseDTO> {
    return this.declarationService.upsertDeclaration(
      websiteId,
      dto.status,
      dto.dateDeclaration,
      user.id,
    );
  }
}
