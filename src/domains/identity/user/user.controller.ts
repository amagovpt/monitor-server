import {
  Controller,
  Post,
  Get,
  Param,
  UseInterceptors,
  Body,
  Query,
  Patch,
  Delete,
  ParseIntPipe,
  HttpCode,
} from '@nestjs/common';
import { UserService } from './user.service';
import { LoggingInterceptor } from 'src/core/log/log.interceptor';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { UserDocs } from './user.swagger';
import { CurrentUser } from 'src/core/authorization/decorators/current-user.decorator';
import { UserQueryDTO } from './dto/request/user-request.dto';
import { UserDTO } from './dto/user.dto';
import { UserDetailDTO } from './dto/user-detail.dto';
import { UpdateMeDTO } from './dto/update-user-me.dto';
import { UserPaginationResponse } from './dto/pagination-response.dto';
import { Protected } from 'src/core/authorization/decorators/protected.decorator';
import { AMS_ROLE_MANAGER, AMS_ROLE_VIEWER } from 'src/core/authorization/policies/role.policies';

@UserDocs.controller
@Controller('users')
@UseInterceptors(LoggingInterceptor)
export class UserController {
  constructor(private readonly userService: UserService) {}

  @UserDocs.findAll
  @Get('')
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_VIEWER,
  })
  async getAllUsers(
    @Query() query: UserQueryDTO,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<UserPaginationResponse> {
    return await this.userService.getUsers({ user: user }, query);
  }
  @UserDocs.getUser
  @Get(':id')
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_VIEWER,
  })
  getUser(@Param('id', ParseIntPipe) id: number): Promise<UserDetailDTO> {
    return this.userService.findById(id);
  }

  @UserDocs.create
  @Post('')
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_MANAGER,
  })
  async createUser(
    @CurrentUser() user: AuthenticatedUser,
    @Body() createUserDto: CreateUserDto,
  ): Promise<UserDTO> {
    return await this.userService.createUser(user, createUserDto);
  }

  @UserDocs.updateMe
  @Patch('me')
  @Protected({
    roles: [RoleSlug.ADMIN, RoleSlug.MONITOR],
  })
  async updateMe(
    @CurrentUser() user: AuthenticatedUser,
    @Body() updateMeDto: UpdateMeDTO,
  ): Promise<UserDTO> {
    return await this.userService.updateMe(user.id, updateMeDto);
  }

  // Manager, not editor: this route changes roles and permissions, including one's own
  @UserDocs.update
  @Patch(':id')
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_MANAGER,
  })
  async updateUser(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateUserDto: UpdateUserDto,
  ): Promise<UserDTO> {
    return await this.userService.updateUser(id, updateUserDto);
  }

  @UserDocs.delete
  @Delete(':id')
  @HttpCode(204)
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_MANAGER,
  })
  async deleteUser(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    return await this.userService.delete(id, user.id);
  }
  @UserDocs.recover
  @Post(':id/restore')
  @HttpCode(204)
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_MANAGER,
  })
  async restoreUser(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    return await this.userService.restoreUser(id, user.id);
  }
}
