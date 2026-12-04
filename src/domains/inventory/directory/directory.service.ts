import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PaginationResponse } from 'src/common/repositories/base.repository';
import { DirectoryRepository } from './repositories/directory.repository';
import { SecurityContext } from 'src/core/authorization/SecurityContext';
import { CreateDirectory } from './dto/create-diretory.dto';
import { UpdateDirectory } from './dto/update-diretory.dto';
import { DirectoryDTO } from './dto/directory.dto';
import { plainToInstance } from 'class-transformer';
import { DirectoryQueryRequestDTO } from './dto/request/query/directory-query-request.dto';

@Injectable()
export class DirectoryService {
  constructor(private readonly repo: DirectoryRepository) {}

  async createOne(
    createDto: CreateDirectory,
    securityContext: SecurityContext,
  ): Promise<DirectoryDTO> {
    const directory = await this.repo.createWithTags(createDto, securityContext.user.id);
    return plainToInstance(DirectoryDTO, directory, { excludeExtraneousValues: true });
  }

  async update(
    directoryId: number,
    updateDto: UpdateDirectory,
    securityContext: SecurityContext,
  ): Promise<DirectoryDTO> {
    const directory = await this.repo.updateWithTags(
      directoryId,
      updateDto,
      securityContext.user.id,
    );
    return plainToInstance(DirectoryDTO, directory, { excludeExtraneousValues: true });
  }

  async delete(ids: number[], securityContext: SecurityContext): Promise<void> {
    for (const id of ids) {
      const { affected } = await this.repo.delete(id);
      if (!affected) {
        throw new NotFoundException(`Directory with ID ${id} not found`);
      }
    }
  }

  async findAll(
    queryArgs: DirectoryQueryRequestDTO,
    securityContext: SecurityContext,
  ): Promise<PaginationResponse<DirectoryDTO>> {
    if (!securityContext?.user?.id) {
      throw new ForbiddenException('User not authenticated');
    }
    const query = {
      filters: queryArgs.filters || {},
      sortings: queryArgs.sorts || {},
      pagination: queryArgs.pagination || {},
      securityContext,
    };

    return this.repo.findManyProjected<DirectoryDTO>(query, [
      'id',
      'name',
      'isInObservatory',
      'tagMatchingStrategy',
      'createdAt',
      'updatedAt',
    ]);
  }

  async getDirectory(directoryId: number): Promise<DirectoryDTO> {
    const directory = await this.repo.findById(directoryId);
    if (!directory) {
      throw new NotFoundException(`Directory with ID ${directoryId} not found`);
    }
    return plainToInstance(DirectoryDTO, directory, { excludeExtraneousValues: true });
  }
}
