import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { CrawlerStatus, CrawlerWebsite } from './entities/crawler-website.entity';
import { ContextAwareRepository } from 'src/common/repositories/context-aware.repository';
import { FilterMap, SortingMap } from 'src/common/repositories/base.repository';
import { BaseFilter, BasePagination, BaseSort, SortCriteria } from 'src/common/interfaces/types';
import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { ConfigService } from '@nestjs/config';
import { getContextIdByRole } from 'src/domains/inventory/context/context.enum';
import { SecurityContext } from 'src/core/authentication/interfaces/types';
import { CrawlerPage } from '../crawler-page/crawler-page.entity';
import xxhash from 'xxhash-wasm';
import { RepositoryTableConfig } from 'src/common/repositories/base-context';
import { CRAWLER_WEBSITE_CONTEXT_METADATA_CONFIG } from './crawler-website.constants';

const OPEN_STATUSES = [CrawlerStatus.PENDING, CrawlerStatus.PROCESSING];

export interface WebsiteCrawlerFilter extends BaseFilter {
  id: number;
  ids: number[] | string[];
  websiteId: number;
  status: CrawlerStatus;
  searchTerm: string;
}
export interface WebsiteCrawlerSorting extends BaseSort {
  id: SortCriteria;
  websiteId: SortCriteria;
  status: SortCriteria;
  pagesCount: SortCriteria;
}
type WebsiteCrawlerQueryRequest = {
  filters: Partial<WebsiteCrawlerFilter>;
  sortings: Partial<WebsiteCrawlerSorting>;
  pagination: Partial<BasePagination>;
  securityContext: SecurityContext;
};
@Injectable()
export class CrawlerWebsiteRepository extends ContextAwareRepository<
  CrawlerWebsite,
  WebsiteCrawlerFilter,
  WebsiteCrawlerSorting,
  BasePagination
> {
  constructor(
    @InjectRepository(CrawlerWebsite)
    private readonly ormRepo: Repository<CrawlerWebsite>,
    protected readonly logger: AppLoggerService,
    protected readonly configService: ConfigService,
    @Inject(CRAWLER_WEBSITE_CONTEXT_METADATA_CONFIG)
    protected readonly tableConfig: RepositoryTableConfig,
  ) {
    logger.setContext(CrawlerWebsiteRepository.name);
    super(ormRepo, logger, configService, tableConfig);
  }
  protected readonly alias = 'cw';

  protected readonly filterMap: FilterMap<WebsiteCrawlerFilter, CrawlerWebsite> = {
    id: (q, val) => this.addFilter(q, 'id', val),
    ids: (q, val) => this.addFilter(q, 'id', val, 'in'),
    searchTerm: (q, val) => {
      q.andWhere('cw.baseUrl ILIKE :searchTerm', { searchTerm: `%${val}%` });
    },
    websiteId: (q, val) => this.addFilter(q, 'websiteId', val),
    status: (q, val) => this.addFilter(q, 'status', val),
  };

  protected readonly sortMap: SortingMap<WebsiteCrawlerSorting, CrawlerWebsite> = {
    id: (q, order) => this.addSort(q, 'id', order),
    websiteId: (q, order) => this.addSort(q, 'websiteId', order),
    status: (q, order) => this.addSort(q, 'status', order),
    pagesCount: (q, order) => this.addSort(q, 'pagesCount', order),
  };

  public async getWebsitesIdsByTags(tagIds: number[]): Promise<{ id: number; base_url: string }[]> {
    const results = await this.dataSource.query<{ id: number; base_url: string }[]>(
      `
      SELECT id,base_url FROM websites WHERE deleted_at IS NULL AND id IN
      (SELECT website_id FROM 
      website_tags WHERE tag_id = ANY($1))`,
      [tagIds],
    );

    return results;
  }

  public async getAllCrawlersWebsites(queryArgs: WebsiteCrawlerQueryRequest): Promise<{
    data: CrawlerWebsite[];
    meta: { currentPage: number; itemsPerPage: number; totalItems: number; totalPages: number };
  }> {
    const query = this.ormRepo.createQueryBuilder(this.alias);

    this.customContextRuleQuery(query, queryArgs.securityContext);
    this.applyDynamicFilters(query, queryArgs.filters);
    this.applyDynamicSorting(query, queryArgs.sortings);

    const count = await query.getCount();

    this.applyPagination(query, queryArgs.pagination);

    const data = await query.getMany();

    const metadataPagination = this.calculatePaginationMeta(
      count,
      queryArgs.pagination?.page ?? 1,
      queryArgs.pagination?.limit ?? 10,
    );

    return {
      data,
      meta: metadataPagination,
    };
  }

  findAllWithPageCounter(): Promise<CrawlerWebsite[]> {
    return this.ormRepo
      .createQueryBuilder()
      .select()
      .loadRelationCountAndMap(`${this.alias}.pageCount`, `${this.alias}.pages`)
      .getMany();
  }
  public async saveManyCrawlWebsites(
    entities: CrawlerWebsite[],
    securityContext: SecurityContext,
  ): Promise<CrawlerWebsite[]> {
    if (entities.length === 0) return [];

    const contextId = securityContext.user?.context?.id;
    if (!contextId) {
      throw new BadRequestException('Security context missing valid context ID for partitioning.');
    }

    const CHUNK_SIZE = 50; // Lotes seguros para o partition router do Postgres
    const savedResults: CrawlerWebsite[] = [];

    for (let i = 0; i < entities.length; i += CHUNK_SIZE) {
      const chunk = entities.slice(i, i + CHUNK_SIZE);

      // 1. Salva o lote de crawlers
      const savedChunk = await this.ormRepo.save(chunk, { chunk: CHUNK_SIZE });
      savedResults.push(...savedChunk);

      // The columns are written out: with only the table name, what the query builder takes the
      // keys for depends on the entity being registered, which it is not in this module
      await this.ormRepo.manager.query(
        `INSERT INTO crawler_websites_contexts (context_id, crawler_id)
         SELECT $1, unnest($2::int[])`,
        [contextId, savedChunk.map((entity) => entity.id)],
      );
    }

    return savedResults;
  }

  /** Crawls of these websites, in the context of the user, that have not finished. */
  public async findOpenCrawls(
    websiteIds: number[],
    securityContext: SecurityContext,
  ): Promise<CrawlerWebsite[]> {
    return this.ormRepo
      .createQueryBuilder(this.alias)
      .innerJoin(
        'crawler_websites_contexts',
        'cwc',
        `cwc.crawler_id = ${this.alias}.id AND cwc.context_id = :contextId`,
        { contextId: securityContext.user.context.id },
      )
      .where(`${this.alias}.websiteId IN (:...websiteIds)`, { websiteIds })
      .andWhere(`${this.alias}.status IN (:...open)`, { open: OPEN_STATUSES })
      .getMany();
  }

  /** Gives up on crawls that have not finished. */
  public async failOpenCrawls(crawlerIds: number[]): Promise<void> {
    if (!crawlerIds.length) return;

    await this.ormRepo.update(
      { id: In(crawlerIds), status: In(OPEN_STATUSES) },
      { status: CrawlerStatus.FAILED },
    );
  }

  async saveWebsiteCrawl(crawlerId: number, urls: string[]): Promise<CrawlerWebsite> {
    const { h64 } = await xxhash();

    const crawlerPages = urls.map((url) => {
      const rawUint64 = h64(url.trim());
      const signedInt64 = BigInt.asIntN(64, rawUint64).toString();

      return {
        crawlerWebsiteId: crawlerId,
        url,
        urlHash: signedInt64,
      };
    });
    return await this.runInTransaction(async (queryRunner) => {
      await queryRunner.manager.upsert(CrawlerPage, crawlerPages, ['crawlerWebsiteId', 'urlHash']);
      return await queryRunner.manager.save(CrawlerWebsite, {
        id: crawlerId,
        status: CrawlerStatus.COMPLETED,
        pageCount: crawlerPages.length,
        updatedAt: new Date(),
      });
    });
  }

  /** The pages found by the given crawls of the context of the user. */
  public async findCrawledPages(
    crawlerIds: number[],
    securityContext: SecurityContext,
  ): Promise<{ websiteId: number; url: string }[]> {
    const contextId = getContextIdByRole(securityContext.user.role_slug);
    if (!contextId) {
      throw new BadRequestException('User role does not have an associated context');
    }

    return (
      this.ormRepo
        .createQueryBuilder()
        .from('crawler_websites', 'cw')
        .select('cw.website_id', 'websiteId')
        .addSelect('cp.url', 'url')
        .where('cw.id IN (:...crawlerIds)', { crawlerIds })
        .innerJoin('crawler_pages', 'cp', 'cp.crawler_website_id = cw.id')
        //  website may have been removed after the crawl
        .innerJoin('websites', 'w', 'w.id = cw.website_id AND w.deleted_at IS NULL')
        .innerJoin(
          'crawler_websites_contexts',
          'cwc',
          'cwc.crawler_id = cw.id AND cwc.context_id = :contextId',
          { contextId },
        )
        .getRawMany()
    );
  }

  /** Among the given crawls, those of the context of the user. */
  public async findCrawlersOfContext(
    crawlerWebsiteIds: number[],
    securityContext: SecurityContext,
  ): Promise<{ id: number; websiteId: number }[]> {
    const contextId = getContextIdByRole(securityContext.user.role_slug);
    if (!contextId) {
      throw new BadRequestException('User role does not have an associated context');
    }

    return this.ormRepo
      .createQueryBuilder(this.alias)
      .select([`${this.alias}.id`, `${this.alias}.websiteId`])
      .innerJoin(
        'crawler_websites_contexts',
        'cwc',
        `cwc.crawler_id = ${this.alias}.id AND cwc.context_id = :contextId`,
        { contextId },
      )
      .where(`${this.alias}.id IN (:...crawlerWebsiteIds)`, { crawlerWebsiteIds })
      .getMany();
  }

  public async deleteCrawlers(crawlerWebsiteIds: number[]): Promise<void> {
    if (!crawlerWebsiteIds.length) return;

    await this.ormRepo.delete(crawlerWebsiteIds);
  }
}
