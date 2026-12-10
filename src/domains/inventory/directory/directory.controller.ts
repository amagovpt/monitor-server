import {
  Controller,
  Post,
  Get,
  Param,
  UseInterceptors,
  Body,
  HttpCode,
  Query,
  Patch,
  Delete,
  ParseIntPipe,
} from '@nestjs/common';
import { DirectoryService } from './directory.service';
import { LoggingInterceptor } from 'src/core/log/log.interceptor';
import { CreateDirectory } from './dto/create-diretory.dto';
import { UpdateDirectory } from './dto/update-diretory.dto';
import { DirectoryDocs } from './directory.swagger';
import { DirectoryQueryRequestDTO } from './dto/request/query/directory-query-request.dto';
import { DirectoryWithAvgScore } from './types';
import { CurrentUser } from 'src/core/authorization/decorators/current-user.decorator';
import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { DirectoryDTO } from './dto/directory.dto';
import { PaginationResponse } from 'src/common/repositories/base.repository';
import { Protected } from 'src/core/authorization/decorators/protected.decorator';
import {
  AMS_ROLE_EDITOR,
  AMS_ROLE_MANAGER,
  AMS_ROLE_VIEWER,
} from 'src/core/authorization/policies/role.policies';

@DirectoryDocs.controller()
@Controller('directories')
@UseInterceptors(LoggingInterceptor)
export class DirectoryController {
  constructor(private readonly directoryService: DirectoryService) {}

  @DirectoryDocs.findAll()
  @Get('')
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_VIEWER,
  })
  async getAllDirectoriesPaginated(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: DirectoryQueryRequestDTO,
  ): Promise<PaginationResponse<DirectoryWithAvgScore>> {
    const securityContext = { user: user };
    return await this.directoryService.findAll(query, securityContext);
  }

  @DirectoryDocs.getDirectory()
  @Get(':directoryId')
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_VIEWER,
  })
  async getDirectoryInfo(
    @Param('directoryId', ParseIntPipe) directoryId: number,
  ): Promise<DirectoryDTO> {
    return await this.directoryService.getDirectory(directoryId);
  }

  @DirectoryDocs.create()
  @Post('')
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_MANAGER,
  })
  async createDirectory(
    @Body() createDirectory: CreateDirectory,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DirectoryDTO> {
    return await this.directoryService.createOne(createDirectory, { user });
  }

  @DirectoryDocs.update()
  @Patch(':directoryId')
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_EDITOR,
  })
  async updateDirectory(
    @Param('directoryId', ParseIntPipe) directoryId: number,
    @Body() updateDirectory: UpdateDirectory,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DirectoryDTO> {
    return await this.directoryService.update(directoryId, updateDirectory, { user });
  }

  @DirectoryDocs.delete()
  @Delete(':directoryId')
  @HttpCode(204)
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_MANAGER,
  })
  async deleteDirectory(
    @Param('directoryId', ParseIntPipe) directoryId: number,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    const securityContext = { user: user };
    await this.directoryService.delete([directoryId], securityContext);
  }
}
