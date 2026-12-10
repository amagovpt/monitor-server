import { Controller, Get, Param } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { ContextService } from './context.service';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { Protected } from 'src/core/authorization/decorators/protected.decorator';
import { ContextCodeParamDTO } from './dto/context-code-param.dto';
import { ContextDTO } from './dto/context.dto';
import { ContextDocs } from './context.swagger';

@ContextDocs.controller()
@Controller('contexts')
@Protected({ roles: [RoleSlug.ADMIN] })
export class ContextController {
  constructor(private readonly contextService: ContextService) {}

  @ContextDocs.getAllContexts()
  @Get()
  async getAllContexts(): Promise<ContextDTO[]> {
    const contexts = await this.contextService.findAll();
    return plainToInstance(ContextDTO, contexts, { excludeExtraneousValues: true });
  }

  @ContextDocs.getContextByCode()
  @Get(':code')
  async getContextByCode(@Param() { code }: ContextCodeParamDTO): Promise<ContextDTO> {
    const context = await this.contextService.findByCode(code);
    return plainToInstance(ContextDTO, context, { excludeExtraneousValues: true });
  }
}
