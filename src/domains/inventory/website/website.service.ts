import { Injectable, NotFoundException } from '@nestjs/common';

import { Website } from './website.entity';
import { SecurityContext } from 'src/core/authorization/SecurityContext';
import { PaginationResponse } from 'src/common/repositories/base.repository';
import { WebsiteRepository } from './repositories/website.repository';
import { UpdateWebsiteDto } from './dto/update-website.dto';
import { CreateWebsiteDto } from './dto/create-website.dto';
import { BaseService } from 'src/common/services/base.service';
import { ContextEnum, ContextMapByRole } from '../context/context.enum';
import { WebsiteDTO } from './dto/response/website.dto';
import { WebsiteQueryRequestDTO } from './dto/request/query/website-query-request.dto';
import { plainToInstance } from 'class-transformer';
import { WebsiteWithScoreDTO } from './dto/response/website-with-score.dto';
import { WebsiteDetailDTO } from './dto/response/website-detail.dto';

@Injectable()
export class WebsiteService extends BaseService {
  constructor(private readonly repository: WebsiteRepository) {
    super('WebsiteService');
  }

  async findMany(
    queryArgs: WebsiteQueryRequestDTO,
    contexts: ContextEnum[],
    securityContext: SecurityContext,
  ): Promise<PaginationResponse<WebsiteWithScoreDTO>> {
    const query = {
      filters: queryArgs.filters || {},
      sortings: queryArgs.sorts || {},
      pagination: queryArgs.pagination || {},
      contexts,
      securityContext,
    };
    const { data, meta } = await this.repository.findManyWithAvgScoreSecure(query);
    return {
      data: plainToInstance(WebsiteWithScoreDTO, data, { excludeExtraneousValues: true }),
      meta,
    };
  }

  async createWebsite(
    createDto: CreateWebsiteDto,
    securityContext: SecurityContext,
  ): Promise<WebsiteDTO> {
    const actorId = securityContext.user.id;

    const website = this.repository.orm.create();
    Object.assign(website, createDto);
    website.createdById = actorId;

    // A website starts in the context of who creates it
    const savedWebsite = await this.repository.createWebsite(website, securityContext, [
      ContextMapByRole[securityContext.user.role_slug],
    ]);

    if (!savedWebsite) {
      throw new Error('Failed to create website');
    }

    return this.toDto(savedWebsite);
  }

  async findOne(id: number, securityContext: SecurityContext): Promise<WebsiteDetailDTO> {
    const website = await this.repository.findOneWithAvgScore(id, securityContext.user.context.id);

    if (!website) {
      throw new NotFoundException(`Website with ID ${id} not found`);
    }
    return plainToInstance(WebsiteDetailDTO, website, { excludeExtraneousValues: true });
  }

  async update(
    websiteId: number,
    updateDto: UpdateWebsiteDto,
    securityContext: SecurityContext,
  ): Promise<WebsiteDTO> {
    const website = await this.repository.findActiveById(websiteId);
    if (!website) {
      throw new NotFoundException(`Website with ID ${websiteId} not found`);
    }
    Object.assign(website, updateDto);
    website.updatedById = securityContext.user.id;
    return this.toDto(await this.repository.save(website));
  }

  async delete(ids: number[], securityContext: SecurityContext): Promise<void> {
    await this.repository.deleteWebsites(ids, securityContext);
  }

  async changeWebsiteUrl(
    websiteId: number,
    baseUrl: string,
    securityContext: SecurityContext,
  ): Promise<WebsiteDTO> {
    const website = await this.repository.findActiveById(websiteId);
    if (!website) {
      throw new NotFoundException(`Website with ID ${websiteId} not found`);
    }
    return this.toDto(await this.repository.changeWebsiteUrl(website, baseUrl, securityContext));
  }

  async changeWebsiteContexts(websiteId: number, contexts: ContextEnum[]): Promise<WebsiteDTO> {
    const website = await this.repository.findActiveById(websiteId);
    if (!website) {
      throw new NotFoundException(`Website with ID ${websiteId} not found`);
    }
    return this.toDto(await this.repository.replaceContexts(website, contexts));
  }

  private toDto(website: Website): WebsiteDTO {
    return plainToInstance(WebsiteDTO, website, { excludeExtraneousValues: true });
  }
}
