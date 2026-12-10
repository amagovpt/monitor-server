import {
  Controller,
  Post,
  Get,
  Param,
  UseInterceptors,
  Body,
  Delete,
  HttpCode,
  Patch,
  Query,
  Logger,
  ParseIntPipe,
} from '@nestjs/common';
import { InstitutionService } from './institution.service';
import { LoggingInterceptor } from 'src/core/log/log.interceptor';
import { CreateInstitutionDto } from './dto/create-institution.dto';
import { UpdateInstitutionDto } from './dto/update-institution.dto';
import { DeleteInstitutionDto } from './dto/delete-institution.dto';
import { InstitutionDocs } from './institution.swagger';
import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { CurrentUser } from 'src/core/authorization/decorators/current-user.decorator';
import {
  AMS_ROLE_EDITOR,
  AMS_ROLE_MANAGER,
  AMS_ROLE_VIEWER,
} from 'src/core/authorization/policies/role.policies';
import { InstitutionRequestDTO } from './dto/request/institution-request.dto';
import { LoggableController } from 'src/common/controllers/loggable.interface';
import { PaginationResponse } from 'src/common/repositories/base.repository';
import { InstitutionResponseDTO } from './dto/institution-response.dto';
import { Protected } from 'src/core/authorization/decorators/protected.decorator';

@InstitutionDocs.controller()
@Controller('institutions')
@UseInterceptors(LoggingInterceptor)
export class InstitutionController implements LoggableController {
  readonly logger = new Logger('InstitutionController');
  constructor(private readonly institutionService: InstitutionService) {}

  @InstitutionDocs.info()
  @Get(':institutionId')
  @HttpCode(200)
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_VIEWER,
  })
  async getInstitution(
    @Param('institutionId', ParseIntPipe) institutionId: number,
  ): Promise<InstitutionResponseDTO> {
    return await this.institutionService.getOne(institutionId);
  }
  @InstitutionDocs.findAllPaged()
  @Get('')
  @HttpCode(200)
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_VIEWER,
  })
  async getAllEntities(
    @Query() institutionRequestDTO: InstitutionRequestDTO,
  ): Promise<PaginationResponse<InstitutionResponseDTO>> {
    return await this.institutionService.findAll(institutionRequestDTO);
  }

  @InstitutionDocs.create()
  @Post('')
  @HttpCode(201)
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_MANAGER,
  })
  async createOrganization(
    @Body() createInstitutionDto: CreateInstitutionDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<InstitutionResponseDTO> {
    return await this.institutionService.createOne(createInstitutionDto, { user });
  }

  @InstitutionDocs.update()
  @Patch(':institutionId')
  @HttpCode(200)
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_EDITOR,
  })
  async updateOrganization(
    @Param('institutionId', ParseIntPipe) institutionId: number,
    @Body() updateInstitutionDto: UpdateInstitutionDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<InstitutionResponseDTO> {
    const { shortName, longName } = updateInstitutionDto;

    return await this.institutionService.update(institutionId, shortName, longName, { user });
  }

  @InstitutionDocs.delete()
  @Delete('')
  @HttpCode(200)
  @Protected({
    roles: [RoleSlug.ADMIN],
    fga: AMS_ROLE_MANAGER,
  })
  async deleteOrganization(@Body() deleteOrganizationDto: DeleteInstitutionDto): Promise<void> {
    const institutionId = deleteOrganizationDto.institutionId;
    await this.institutionService.delete(institutionId);
  }
}
