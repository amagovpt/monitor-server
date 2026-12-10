import { Inject, Injectable } from '@nestjs/common';
import { Page } from './page.entity';
import { FilterMap, PaginationResponse, SortingMap } from 'src/common/repositories/base.repository';
import { Brackets, Repository, SelectQueryBuilder } from 'typeorm';
import { ConfigService } from '@nestjs/config/dist/config.service';
import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { InjectRepository } from '@nestjs/typeorm/dist/common/typeorm.decorators';
import { ContextEnum, getContextIdByCode } from '../context/context.enum';
import { SecurityContext } from 'src/core/authentication/interfaces/types';
import { PageWithEvaluationDTO } from './dto/response/page-with-evaluation.dto';
import { PageDetailDTO } from './dto/response/page-detail.dto';
import { ContextAwareRepository } from 'src/common/repositories/context-aware.repository';
import type { PageFilter, PageSort, PagePagination, PageQueryRequest, PageRecord } from './types';
import {
  BASE_CONTEXT_CONFIG_TOKEN,
  RepositoryTableConfig,
} from 'src/common/repositories/base-context';

@Injectable()
export class PageRepository extends ContextAwareRepository<
  Page,
  PageFilter,
  PageSort,
  PagePagination
> {
  protected readonly alias = 'p';

  constructor(
    @InjectRepository(Page) orm: Repository<Page>,
    logger: AppLoggerService,
    configService: ConfigService,
    @Inject(BASE_CONTEXT_CONFIG_TOKEN)
    tableConfig: RepositoryTableConfig,
  ) {
    super(orm, logger, configService, tableConfig);
  }

  protected readonly filterMap: FilterMap<PageFilter, Page> = {
    id: (query, value) => this.addFilter(query, 'id', value, 'eq'),
    ids: (query, value) => this.addFilter(query, 'id', value, 'in'),
    archived: (query, value) =>
      query.andWhere(`${this.alias}.archived_at IS ${value ? 'NOT NULL' : 'NULL'}`),
    searchTerm: (query, val) => {
      if (val && val.trim().length >= 3) {
        const term = `%${val.trim()}%`;

        query.andWhere(
          new Brackets((qb) => {
            qb.where(`${this.alias}.url ILIKE :searchTerm`, { searchTerm: term }).orWhere(
              `${this.alias}.website_id IN (
              SELECT w.id FROM websites w WHERE w.title ILIKE :searchTerm
              )`,
              { searchTerm: term },
            );
          }),
        );
      }
    },
    websiteId: (query, val) => this.addFilter(query, 'websiteId', val, 'eq'),
    contexts: (query, val) => {
      if (val && val.length > 0) {
        query
          .innerJoin(`${this.alias}.contexts`, 'context')
          .andWhere('context.code IN (:...contextCodes)', { contextCodes: val.map((c) => c.code) });
      }
    },
  };

  protected readonly sortMap: SortingMap<PageSort, Page> = {
    id: (query, order) => this.addSort(query, 'id', order),
    url: (query, order) => this.addSort(query, 'url', order),
    isInObservatory: (query, order) => query.addOrderBy(`${this.alias}.is_in_observatory`, order),
    websiteId: (query, order) => this.addSort(query, 'websiteId', order),
    createdAt: (query, order) => query.addOrderBy(`${this.alias}.created_at`, order),
    score: (query, order) => query.addOrderBy(this.latestEvaluationScoreSql(), order, 'NULLS LAST'),
  };

  /**
   * Filters with EXISTS instead of the base class join, which returns a page
   * once per matching context when several contexts are requested.
   */
  protected override applyContextRules(
    query: SelectQueryBuilder<Page>,
    contexts: ContextEnum[] | undefined,
    securityContext: SecurityContext,
  ): void {
    const contextId = securityContext?.user?.context?.id;
    if (!contextId) {
      throw new Error('User does not have an associated context');
    }

    const contextIds = contexts?.length
      ? contexts.map((code) => getContextIdByCode(code))
      : [contextId];

    query.andWhere(
      `EXISTS (
        SELECT 1 FROM page_contexts pc
        WHERE pc.page_id = ${this.alias}.id
          AND pc.context_id IN (:...contextIds)
      )`,
      { contextIds },
    );
  }

  /**
   * The evaluations of the page that count: only those of the contexts whose pages are asked
   * for, so that Monitor never gets the evaluations of the AMS.
   *
   * Needs the parameter `contextIds`.
   */
  private latestEvaluationFromSql(): string {
    return `FROM evaluations e
      WHERE e.page_id = ${this.alias}.id
        AND EXISTS (
          SELECT 1 FROM evaluation_contexts ec
          WHERE ec.evaluation_id = e.id AND ec.context_id IN (:...contextIds)
        )
      ORDER BY e.created_at DESC
      LIMIT 1`;
  }

  /**
   * Scalar subquery returning the score of the page's most recent evaluation.
   * Returns NULL when the page has never been evaluated.
   */
  protected latestEvaluationScoreSql(): string {
    return `(
      SELECT e.score
      ${this.latestEvaluationFromSql()}
    )`;
  }

  async findManyWithLastEvalScore(
    queryArgs: PageQueryRequest,
  ): Promise<PaginationResponse<PageWithEvaluationDTO>> {
    const { filters, sortings, pagination } = queryArgs;
    const connection = this.getOrmRepository().manager.connection;

    const query = connection.createQueryBuilder().from(Page, this.alias);

    this.applyContextRules(query, queryArgs.contexts, queryArgs.securityContext);
    this.applyDynamicFilters(query, filters);
    this.applyDynamicSorting(query, sortings);

    // Deterministic tie-breaker so pagination is stable when many pages share
    // the same score (or have no evaluation at all).
    if (!(`${this.alias}.id` in query.expressionMap.orderBys)) {
      query.addOrderBy(`${this.alias}.id`, 'ASC');
    }

    const countQuery = connection.createQueryBuilder().from(Page, this.alias);
    this.applyContextRules(countQuery, queryArgs.contexts, queryArgs.securityContext);
    this.applyDynamicFilters(countQuery, filters);
    countQuery.select(`COUNT(${this.alias}.id)`, 'total');

    query.select([
      `${this.alias}.id AS id`,
      `${this.alias}.url AS url`,
      `${this.alias}.website_id AS "websiteId"`,
      `${this.alias}.created_at AS "createdAt"`,
      `${this.alias}.updated_at AS "updatedAt"`,
      `${this.alias}.is_in_observatory AS "isInObservatory"`,
      `${this.alias}.created_by_id AS "createdById"`,
      `${this.alias}.updated_by_id AS "updatedById"`,
      `${this.alias}.deleted_at AS "deletedAt"`,
      `${this.alias}.deleted_by_id AS "deletedById"`,
      `${this.alias}.archived_at AS "archivedAt"`,
      `(
      SELECT json_build_object(
        'id', e.id,
        'score', e.score,
        'createdAt', e.created_at,
        'A', e."A",
        'AA', e."AA",
        'AAA', e."AAA",
        'tagCount', e.tag_count
      )
      ${this.latestEvaluationFromSql()}
    ) AS evaluation`,
    ]);

    this.applyPagination(query, pagination);

    const [rawData, countResult] = await Promise.all([
      query.getRawMany(),
      countQuery.getRawOne<{ total: string }>(),
    ]);

    const totalCount = parseInt(countResult?.total ?? '0', 10);

    const metadataPagination = this.calculatePaginationMeta(
      totalCount,
      pagination?.page ?? 1,
      pagination?.limit ?? 10,
    );

    return {
      data: rawData,
      meta: metadataPagination,
    };
  }
  async findByPageByWebsiteId(
    websiteId: number,
    pageId: number,
    securityContext: SecurityContext,
  ): Promise<PageDetailDTO | null> {
    const contextId = securityContext.user.context.id ?? null;
    if (contextId === null) return null;

    const query = this.getOrmRepository().createQueryBuilder(this.alias);
    query
      .select([
        `${this.alias}.id AS id`,
        `${this.alias}.url AS url`,
        `${this.alias}.website_id AS "websiteId"`,
        `${this.alias}.is_in_observatory AS "isInObservatory"`,
        `${this.alias}.created_at AS "createdAt"`,
        `${this.alias}.updated_at AS "updatedAt"`,
        `${this.alias}.created_by_id AS "createdById"`,
        `${this.alias}.updated_by_id AS "updatedById"`,
        `${this.alias}.deleted_at AS "deletedAt"`,
        `${this.alias}.deleted_by_id AS "deletedById"`,
        `${this.alias}.archived_at AS "archivedAt"`,
        `${this.latestEvaluationScoreSql()}::float AS "score"`,
      ])
      .where(`${this.alias}.id = :pageId`, { pageId })
      .andWhere(`${this.alias}.website_id = :websiteId`, { websiteId })
      .andWhere(`${this.alias}.deleted_at IS NULL`)
      .andWhere(
        `${this.alias}.id IN (
        SELECT page_id
        FROM page_contexts
        WHERE context_id = :contextId
      )`,
        { contextId },
      )
      .setParameter('contextIds', [contextId]);
    return (await query.getRawOne<PageDetailDTO>()) ?? null;
  }

  /** Returns the subset of the given page IDs that belong to the website. */
  async filterIdsByWebsite(websiteId: number, pageIds: number[]): Promise<number[]> {
    if (!pageIds.length) return [];

    const rows: { id: number }[] = await this.dataSource.query(
      `SELECT id FROM pages WHERE website_id = $1::int AND id = ANY($2::int[])`,
      [websiteId, pageIds],
    );

    return rows.map((r) => r.id);
  }

  async upsertPages(
    websiteId: number,
    records: PageRecord[],
    securityContext: SecurityContext,
  ): Promise<number[]> {
    if (!records.length) return [];

    const urls = records.map((r) => r.url);
    const hashes = records.map((r) => r.urlHash);
    return await this.runInTransaction(async (queryRunner) => {
      const query = `
      WITH incoming_data AS (
        SELECT 
          $1::int AS website_id,
          u.url,
          u.url_hash::bigint AS url_hash
        FROM unnest($2::text[], $3::text[]) AS u(url, url_hash)
      ),
      upserted_pages AS (
        INSERT INTO pages (website_id, url, url_hash, created_by_id, updated_by_id, deleted_at)
        SELECT 
          website_id, 
          url, 
          url_hash, 
          $4::int, 
          $4::int, 
          NULL
        FROM incoming_data
        ON CONFLICT (website_id, url_hash) DO UPDATE
        SET 
          deleted_at = NULL,
          deleted_by_id = NULL,
          updated_by_id = EXCLUDED.updated_by_id,
          updated_at = CURRENT_TIMESTAMP
        RETURNING id
      )
      SELECT id FROM upserted_pages;
    `;

      const rows: { id: number }[] = await queryRunner.query(query, [
        websiteId,
        urls,
        hashes,
        securityContext.user.id ?? null,
      ]);

      const pageIds = rows.map((r) => r.id);

      if (pageIds.length > 0) {
        await this.addContextRules(queryRunner, pageIds, undefined, securityContext);
      }

      return pageIds;
    });
  }
  async deletePagesWithContextCheck(
    pageIds: number[],
    securityContext: SecurityContext,
  ): Promise<void> {
    if (!pageIds.length) {
      return;
    }

    await this.runInTransaction(async (queryRunner) => {
      const query = `
      WITH target_pages AS (
        SELECT p.id
        FROM pages p
        WHERE p.id = ANY($1::int[])
          AND p.deleted_at IS NULL
        ORDER BY p.id ASC
        FOR UPDATE
      ),
      removed_contexts AS (
        DELETE FROM page_contexts pc
        USING target_pages tp
        WHERE pc.page_id = tp.id
          AND pc.context_id = $2::int
        RETURNING pc.page_id
      ),
      orphaned_pages AS (
        -- Verifica se restou QUALQUER outro contexto associado à página
        SELECT DISTINCT rc.page_id AS id
        FROM removed_contexts rc
        WHERE NOT EXISTS (
          SELECT 1
          FROM page_contexts pc
          WHERE pc.page_id = rc.page_id
            AND pc.context_id <> $2::int
        )
      ),
      classified_orphans AS (
        -- Separa quem tem histórico de evaluations de quem pode ser purgado
        SELECT 
          op.id,
          EXISTS (
            SELECT 1 
            FROM evaluations e 
            WHERE e.page_id = op.id
          ) AS has_evaluations
        FROM orphaned_pages op
      ),
      hard_deleted_pages AS (
        -- Purga páginas sem histórico de auditoria
        DELETE FROM pages p
        USING classified_orphans co
        WHERE p.id = co.id 
          AND co.has_evaluations = FALSE
        RETURNING p.id
      ),
      soft_deleted_pages AS (
        -- Aplica soft delete apenas às que possuem evaluations associadas
        UPDATE pages p
        SET 
          deleted_at = CURRENT_TIMESTAMP,
          updated_by_id = $3::int
        FROM classified_orphans co
        WHERE p.id = co.id 
          AND co.has_evaluations = TRUE
        RETURNING p.id
      )
      SELECT 
        (SELECT COUNT(*)::int FROM removed_contexts) AS unlinked_count,
        (SELECT COUNT(*)::int FROM soft_deleted_pages) AS soft_deleted_count,
        (SELECT COUNT(*)::int FROM hard_deleted_pages) AS hard_deleted_count;
    `;

      await queryRunner.query(query, [
        pageIds,
        securityContext.user.context.id,
        securityContext.user.id ?? null,
      ]);
    });
  }

  public changePageContexts(
    pageId: number[],
    contexts: ContextEnum[],
    securityContext: SecurityContext,
  ): Promise<void> {
    return this.runInTransaction(async (queryRunner) => {
      await this.substituteContextRules(queryRunner, pageId, contexts, securityContext);
    });
  }

  public async toggleObservatoryStatus(
    website: number,
    pageId: number,
    securityContext: SecurityContext,
  ): Promise<boolean> {
    const query = `
      UPDATE pages
        SET is_in_observatory = NOT is_in_observatory,
            updated_by_id = $2::int,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $1::int
          AND website_id = $3::int
          AND deleted_at IS NULL
          AND EXISTS (
              SELECT 1
              FROM page_contexts_ams
              WHERE page_id = $1::int
          )
        RETURNING id;
    `;
    // Postgres gives [rows, rowCount] for an UPDATE
    const [updated] = await this.dataSource.query(query, [
      pageId,
      securityContext.user.id ?? null,
      website,
    ]);
    return updated.length > 0;
  }
}
