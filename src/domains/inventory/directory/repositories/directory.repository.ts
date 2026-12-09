import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository } from 'typeorm';
import { Directory } from '../directory.entity';
import { BaseTransactionalRepository } from 'src/common/repositories/base-transactional.repository';
import {
  FilterMap,
  PaginationResponse,
  QueryRequest,
  SortingMap,
} from 'src/common/repositories/base.repository';
import { BaseFilter, BasePagination, BaseSort, SortCriteria } from 'src/common/interfaces/types';
import { ConfigService } from '@nestjs/config/dist/config.service';
import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { CreateDirectory } from '../dto/create-diretory.dto';
import { UpdateDirectory } from '../dto/update-diretory.dto';
import { DirectoryWithAvgScore } from '../types';
import { SecurityContext } from 'src/core/authorization/SecurityContext';
import { directoryScoresSql } from '../directory-score.sql';

export interface DirectoryFilter extends BaseFilter {
  id?: number;
  name?: string;
  isInObservatory?: boolean;
  searchTerm?: string;
}

export interface DirectorySort extends BaseSort {
  name?: SortCriteria;
  createdAt?: SortCriteria;
  score?: SortCriteria;
}

@Injectable()
export class DirectoryRepository extends BaseTransactionalRepository<
  Directory,
  DirectoryFilter,
  DirectorySort
> {
  protected readonly alias = 'd';

  constructor(
    @InjectRepository(Directory)
    protected readonly ormRepo: Repository<Directory>,
    logger: AppLoggerService,
    configService: ConfigService,
  ) {
    super(ormRepo, logger, configService);
  }

  protected readonly filterMap: FilterMap<DirectoryFilter, Directory> = {
    ids: (query, value) => query.andWhere(`${this.alias}.id IN (:...ids)`, { ids: value }),
    id: (query, value) => query.andWhere(`${this.alias}.id = :id`, { id: value }),
    name: (query, value) =>
      query.andWhere(`${this.alias}.name ILIKE :name`, { name: `%${value}%` }),
    isInObservatory: (query, value) =>
      query.andWhere(`${this.alias}.isInObservatory = :isInObservatory`, {
        isInObservatory: value,
      }),
    searchTerm: (query, value) => {
      query.andWhere(
        new Brackets((qb) => {
          qb.where(`${this.alias}.name ILIKE :searchTerm`, { searchTerm: `%${value}%` });
        }),
      );
    },
  };

  protected readonly sortMap: SortingMap<DirectorySort, Directory> = {
    id: (query, order) => this.addSort(query, 'id', order),
    name: (query, order) => this.addSort(query, 'name', order),
    createdAt: (query, order) => this.addSort(query, 'createdAt', order),
    // The join with the scores is made by `findManyWithAvgScore`
    score: (query, order) => query.addOrderBy('ds.score', order, 'NULLS LAST'),
  };

  public async findManyWithAvgScore(
    queryArgs: QueryRequest<DirectoryFilter, DirectorySort, BasePagination> & {
      securityContext: SecurityContext;
    },
  ): Promise<PaginationResponse<DirectoryWithAvgScore>> {
    const { filters, sortings, pagination } = queryArgs;
    const connection = this.orm.manager.connection;

    const query = connection.createQueryBuilder().from(Directory, this.alias);
    // The score of every directory is calculated in one query, not once for each one
    query.leftJoin(`(${directoryScoresSql})`, 'ds', `ds.directory_id = ${this.alias}.id`);
    this.applyDynamicFilters(query, filters);
    this.applyDynamicSorting(query, sortings);
    // Each context sees only the pages and evaluations of its own context
    query.setParameter('scoreContextId', queryArgs.securityContext.user.context.id);

    // Deterministic tie-breaker so pagination stays stable.
    if (!(`${this.alias}.id` in query.expressionMap.orderBys)) {
      query.addOrderBy(`${this.alias}.id`, 'ASC');
    }

    const countQuery = connection.createQueryBuilder().from(Directory, this.alias);
    this.applyDynamicFilters(countQuery, filters);
    countQuery.select(`COUNT(${this.alias}.id)`, 'total');

    query.select([
      `${this.alias}.id AS id`,
      `${this.alias}.name AS name`,
      `${this.alias}.is_in_observatory AS "isInObservatory"`,
      `${this.alias}.tag_matching_strategy AS "tagMatchingStrategy"`,
      `${this.alias}.created_at AS "createdAt"`,
      `${this.alias}.updated_at AS "updatedAt"`,
      'ds.score::float AS "avgScore"',
    ]);

    const { page, limit } = this.applyPagination(query, pagination);

    const [data, countResult] = await Promise.all([
      query.getRawMany<DirectoryWithAvgScore>(),
      countQuery.getRawOne<{ total: string }>(),
    ]);

    const total = parseInt(countResult?.total ?? '0', 10);
    return { data, meta: this.calculatePaginationMeta(total, page, limit) };
  }

  async createWithTags(dto: CreateDirectory, userId: number): Promise<Directory> {
    return this.runInTransaction(async (qr) => {
      const directory = this.ormRepo.create({
        name: dto.name,
        isInObservatory: dto.isInObservatory,
        tagMatchingStrategy: dto.strategy,
        createdById: userId,
      });
      const saved = await qr.manager.save(Directory, directory);

      return saved;
    });
  }

  async updateWithTags(
    directoryId: number,
    updateDto: UpdateDirectory,
    userId: number,
  ): Promise<Directory> {
    const { name, isInObservatory, strategy } = updateDto;

    return this.runInTransaction(async (qr) => {
      const updatePayload: Partial<Directory> = {};
      if (name !== undefined) updatePayload.name = name;
      if (isInObservatory !== undefined) updatePayload.isInObservatory = isInObservatory;
      if (strategy !== undefined) updatePayload.tagMatchingStrategy = strategy;

      if (Object.keys(updatePayload).length > 0) {
        await qr.manager.update(
          Directory,
          { id: directoryId },
          { ...updatePayload, updatedById: userId },
        );
      }

      const directory = await qr.manager.findOne(Directory, {
        where: { id: directoryId },
      });

      if (!directory) throw new NotFoundException(`Directory ${directoryId} not found`);

      return directory;
    });
  }
}
