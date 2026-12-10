import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { SecurityContext } from 'src/core/authorization/SecurityContext';
import { Brackets, IsNull, Not, QueryRunner, Repository, SelectQueryBuilder } from 'typeorm';
import { FilterMap, PaginationResponse, SortingMap } from 'src/common/repositories/base.repository';
import { toCanonicalBaseUrl, Website } from '../website.entity';
import { WebsiteFilter, WebsiteSort, WebsitePagination, WebsiteQueryRequest } from '../types';
import { WebsiteWithScoreDTO } from '../dto/response/website-with-score.dto';
import { WebsiteDetailDTO } from '../dto/response/website-detail.dto';
import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { ContextEnum, ContextMap, ContextMapByRole } from '../../context/context.enum';
import { Context } from '../../context/context.entity';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { FGA_RESOURCE } from 'src/core/authorization/types/fga.types';
import { AUTHORIZATION_ACTION } from 'src/core/authorization/registry/registry.keys';
import { AuthorizationEvent } from 'src/core/authorization/queue/payload.types';
import { ContextAwareRepository } from 'src/common/repositories/context-aware.repository';
import { avgLastEvaluationScoreSql, websiteScoresSql } from '../website-score.sql';
import { RepositoryTableConfig } from 'src/common/repositories/base-context';
import { WEBSITE_CONTEXT_METADATA_CONFIG } from '../website.constants';

@Injectable()
export class WebsiteRepository extends ContextAwareRepository<
  Website,
  WebsiteFilter,
  WebsiteSort,
  WebsitePagination
> {
  protected readonly alias = 'w';

  constructor(
    @InjectRepository(Website)
    public readonly orm: Repository<Website>,
    protected readonly logger: AppLoggerService,
    protected readonly configService: ConfigService,
    protected readonly outboxService: OutboxService,
    @Inject(WEBSITE_CONTEXT_METADATA_CONFIG)
    protected readonly tableConfig: RepositoryTableConfig,
  ) {
    super(orm, logger, configService, tableConfig);
  }

  protected readonly filterMap: FilterMap<WebsiteFilter, Website> = {
    ids: (query, value) => query.andWhereInIds(value),
    searchTerm: (query, value) => {
      query.andWhere(
        new Brackets((qb) => {
          qb.where(`${this.alias}.title ILIKE :searchTerm`, { searchTerm: `%${value}%` }).orWhere(
            `${this.alias}.base_url ILIKE :searchTerm`,
            { searchTerm: `%${value}%` },
          );
        }),
      );
    },
    baseUrl: (query, value) => {
      query.andWhere(`${this.alias}.base_url = :baseUrl`, { baseUrl: value });
    },
    directoryId: (query, value) => {
      query.andWhere(
        `${this.alias}.id IN (
        SELECT UNNEST(v.website_ids)
        FROM v_directory_websites v
        WHERE v.id = :directoryId
      )`,
        { directoryId: value },
      );
    },
    institutionId: (query, value) => {
      query.andWhere(`${this.alias}.institution_id = :institutionId`, {
        institutionId: value,
      });
    },
    tagId: (query, value) => {
      query.innerJoin('website_tags', 'wt', `wt.website_id = ${this.alias}.id`);
      query.andWhere(`wt.tag_id = :tagId`, { tagId: value });
    },
  };

  protected readonly sortMap: SortingMap<WebsiteSort, Website> = {
    id: (query, order) => this.addSort(query, 'id', order),
    title: (query, order) => this.addSort(query, 'title', order),
    createdAt: (query, order) => this.addSort(query, 'createdAt', order),
    baseUrl: (query, order) => this.addSort(query, 'baseUrl', order),
    institutionId: (query, order) => this.addSort(query, 'institutionId', order),
    // The join with the scores is made by `findManyWithAvgScoreSecure`
    score: (query, order) => query.addOrderBy('ws.score', order, 'NULLS LAST'),
  };

  public async findMany(): Promise<PaginationResponse<Website>> {
    throw new Error('Not Allowed');
  }

  public async findManySecure(
    queryArgs: WebsiteQueryRequest,
  ): Promise<PaginationResponse<Website>> {
    const query = this.orm.createQueryBuilder(`${this.alias}`);
    this.applyPaginationConstraints(query, queryArgs.contexts, queryArgs.securityContext);
    this.applyDynamicFilters(query, queryArgs.filters);
    this.applyDynamicSorting(query, queryArgs.sortings);
    this.applyPagination(query, queryArgs.pagination);

    const [data, count] = await query.getManyAndCount();
    const metadataPagination = this.calculatePaginationMeta(
      count,
      queryArgs.pagination?.page ?? 1,
      queryArgs.pagination?.limit ?? 10,
    );
    return { data, meta: metadataPagination };
  }

  public async findManyWithAvgScoreSecure(
    queryArgs: WebsiteQueryRequest,
  ): Promise<PaginationResponse<WebsiteWithScoreDTO>> {
    const { contexts, securityContext, filters, sortings, pagination } = queryArgs;
    const connection = this.orm.manager.connection;

    const query = connection.createQueryBuilder().from(Website, this.alias);
    this.applyPaginationConstraints(query, contexts, securityContext);
    this.applyDynamicFilters(query, filters);
    // Sorting by score needs the score of every website: one query for all of them, joined,
    // is much faster than one for each row. Without it, only the rows of the page are scored.
    const sortedByScore = sortings?.score !== undefined;
    if (sortedByScore) {
      query.leftJoin(`(${websiteScoresSql})`, 'ws', `ws.website_id = ${this.alias}.id`);
    }
    this.applyDynamicSorting(query, sortings);
    // Each context sees only the pages and evaluations of its own context
    query.setParameter('scoreContextId', securityContext.user.context.id);

    // Deterministic tie-breaker so pagination stays stable.
    if (!(`${this.alias}.id` in query.expressionMap.orderBys)) {
      query.addOrderBy(`${this.alias}.id`, 'ASC');
    }

    const countQuery = connection.createQueryBuilder().from(Website, this.alias);
    this.applyPaginationConstraints(countQuery, contexts, securityContext);
    this.applyDynamicFilters(countQuery, filters);
    countQuery.select(`COUNT(DISTINCT ${this.alias}.id)`, 'total');

    query.select(this.readColumns(sortedByScore ? 'ws.score' : this.avgLastEvaluationScoreSql()));

    const { page, limit } = this.applyPagination(query, pagination);

    const [rawData, countResult] = await Promise.all([
      query.getRawMany<WebsiteWithScoreDTO>(),
      countQuery.getRawOne<{ total: string }>(),
    ]);

    const totalCount = parseInt(countResult?.total ?? '0', 10);

    return { data: rawData, meta: this.calculatePaginationMeta(totalCount, page, limit) };
  }

  /**
   * The website with its score, in the context of who asks, and its institution (null when it has
   * none). Null when the website does not exist or was deleted.
   */
  public async findOneWithAvgScore(
    id: number,
    scoreContextId: number,
  ): Promise<WebsiteDetailDTO | null> {
    const row = await this.orm.manager.connection
      .createQueryBuilder()
      .from(Website, this.alias)
      .leftJoin(`${this.alias}.institution`, 'i')
      .select(this.readColumns(this.avgLastEvaluationScoreSql()))
      .addSelect([
        'i.id AS "iId"',
        'i.short_name AS "iShortName"',
        'i.long_name AS "iLongName"',
        'i.created_at AS "iCreatedAt"',
        'i.updated_at AS "iUpdatedAt"',
        'i.created_by_id AS "iCreatedById"',
        'i.updated_by_id AS "iUpdatedById"',
      ])
      .where(`${this.alias}.id = :id`, { id })
      .andWhere(`${this.alias}.deleted_at IS NULL`)
      .setParameter('scoreContextId', scoreContextId)
      .getRawOne();
    if (!row) return null;

    const {
      iId,
      iShortName,
      iLongName,
      iCreatedAt,
      iUpdatedAt,
      iCreatedById,
      iUpdatedById,
      ...website
    } = row;
    // The detail gives the institution itself, not its id
    delete website.institutionId;
    return {
      ...website,
      institution:
        iId == null
          ? null
          : {
              id: iId,
              shortName: iShortName,
              longName: iLongName,
              createdAt: iCreatedAt,
              updatedAt: iUpdatedAt,
              createdById: iCreatedById,
              updatedById: iUpdatedById,
            },
    };
  }

  /** The columns of a website as the reads give it. `score` is the SQL of its average score */
  private readColumns(score: string): string[] {
    const w = this.alias;
    return [
      `${w}.id AS id`,
      `${w}.title AS title`,
      `${w}.base_url AS "baseUrl"`,
      `${w}.institution_id AS "institutionId"`,
      `${w}.is_in_observatory AS "isInObservatory"`,
      `${w}.created_at AS "createdAt"`,
      `${w}.updated_at AS "updatedAt"`,
      `${w}.created_by_id AS "createdById"`,
      `${w}.updated_by_id AS "updatedById"`,
      `${w}.deleted_at AS "deletedAt"`,
      `${w}.deleted_by_id AS "deletedById"`,
      `${score}::float AS "avgScore"`,
    ];
  }

  protected avgLastEvaluationScoreSql(): string {
    return avgLastEvaluationScoreSql(`${this.alias}.id`);
  }

  private applyPaginationConstraints(
    query: SelectQueryBuilder<Website>,
    contexts: ContextEnum[],
    securityContext: SecurityContext,
  ): void {
    query.andWhere(`${this.alias}.deleted_at IS NULL`);

    if (contexts && contexts.length > 0) {
      query
        .innerJoin(`${this.alias}.contexts`, this.contextAlias)
        .andWhere(`${this.contextAlias}.code IN (:...contextCodes)`, { contextCodes: contexts });
    } else {
      const contextUser = ContextMapByRole[securityContext.user.role_slug];
      if (!contextUser) {
        throw new BadRequestException('User role does not have an associated context');
      }
      query
        .innerJoin(`${this.alias}.contexts`, this.contextAlias)
        .andWhere(`${this.contextAlias}.code = :contextCode`, { contextCode: contextUser });
    }
    if (securityContext.user.role_slug !== RoleSlug.ADMIN) {
      const userId = securityContext.user.id;
      query.andWhere(
        new Brackets((qb) => {
          qb.where(
            `EXISTS (
              SELECT 1 FROM users_websites uw 
              WHERE uw.website_id = ${this.alias}.id AND uw.user_id = :userId
            )`,
          ).orWhere(
            `EXISTS (
              SELECT 1 FROM team_websites tw 
              JOIN team_member ut ON ut.team_id = tw.team_id 
              WHERE tw.website_id = ${this.alias}.id AND ut.user_id = :userId
            )`,
          );
        }),
        { userId },
      );
    }
  }

  /** Returns the website only if it is not soft deleted. */
  public findActiveById(id: number): Promise<Website | null> {
    return this.orm.findOneBy({ id, deletedAt: IsNull() });
  }

  /** The contexts are referenced by id: the Context rows themselves are not this module's */
  private contextRefs(contexts: ContextEnum[]): Context[] {
    return contexts.map((code) => ({ id: ContextMap[code] }) as Context);
  }

  /** Replaces the contexts of the website with the given ones */
  public async replaceContexts(website: Website, contexts: ContextEnum[]): Promise<Website> {
    website.contexts = this.contextRefs(contexts);
    return await this.orm.save(website);
  }

  /**
   * Creates the website in the given contexts, or restores the soft deleted one that holds the
   * same base URL. Throws a conflict when an active website already uses it.
   */
  public async createWebsite(
    website: Website,
    securityContext: SecurityContext,
    contexts: ContextEnum[],
  ): Promise<Website> {
    website.contexts = this.contextRefs(contexts);
    const baseUrl = toCanonicalBaseUrl(website.baseUrl);

    return await this.runInTransaction(async (queryRunner) => {
      const { manager } = queryRunner;
      const existing = await manager.findOne(Website, {
        where: { baseUrl },
        lock: { mode: 'pessimistic_write' },
      });

      if (existing && !existing.deletedAt) {
        throw new ConflictException(`A website with the base URL ${baseUrl} already exists`);
      }

      const savedWebsite = existing
        ? await this.restoreWebsite(queryRunner, existing, website, securityContext)
        : await manager.save(Website, website);

      await this.outboxService.putInOutbox(manager, {
        aggregateType: FGA_RESOURCE.WEBSITE,
        aggregateId: 1,
        action: AUTHORIZATION_ACTION.WEBSITE_CREATE,
        eventType: AuthorizationEvent.AUTHORIZATION,
        payload: {
          resourceType: FGA_RESOURCE.WEBSITE,
          resourceId: savedWebsite.id,
          action: AUTHORIZATION_ACTION.WEBSITE_CREATE,
        },
      });
      return savedWebsite;
    });
  }

  private async restoreWebsite(
    queryRunner: QueryRunner,
    existing: Website,
    data: Website,
    securityContext: SecurityContext,
  ): Promise<Website> {
    // Restores the pages removed along with the website: both got the timestamp of
    // that transaction. Compared in SQL, as a JS Date would lose the microseconds.
    // Must run before the website loses its own deletion date.
    await queryRunner.query(
      `UPDATE pages p
      SET deleted_at = NULL,
          deleted_by_id = NULL,
          updated_by_id = $2::int
      FROM websites w
      WHERE w.id = $1
        AND p.website_id = w.id
        AND p.deleted_at = w.deleted_at`,
      [existing.id, securityContext.user.id ?? null],
    );
    await queryRunner.manager.update(Website, existing.id, {
      title: data.title,
      institutionId: data.institutionId ?? existing.institutionId,
      updatedById: securityContext.user.id,
      deletedAt: null,
      deletedById: null,
    });
    await this.upsertContextRules(queryRunner, [existing.id], undefined, securityContext);

    return queryRunner.manager.findOneByOrFail(Website, { id: existing.id });
  }

  public async deleteWebsites(
    websiteIds: number[],
    securityContext: SecurityContext,
  ): Promise<{ hardDeletedIds: number[]; softDeletedIds: number[] }> {
    if (!websiteIds.length) {
      return { hardDeletedIds: [], softDeletedIds: [] };
    }

    return await this.runInTransaction(async (queryRunner) => {
      const query = `
      WITH target_websites AS (
        SELECT w.id
        FROM websites w
        WHERE w.id = ANY($1::int[])
          AND w.deleted_at IS NULL
        ORDER BY w.id ASC
        FOR UPDATE
      ),
      -- Quem tem acesso ao website é removido em ambos os casos. Os contextos do
      -- website e das páginas ficam (no soft delete), para o restauro os recuperar.
      removed_user_assignments AS (
        DELETE FROM users_websites uw
        USING target_websites tw
        WHERE uw.website_id = tw.id
      ),
      removed_team_assignments AS (
        DELETE FROM team_websites tmw
        USING target_websites tw
        WHERE tmw.website_id = tw.id
      ),
      -- Os crawls são rascunhos de descoberta: não voltam no restauro. As suas páginas
      -- e contextos saem em cascata.
      removed_crawls AS (
        DELETE FROM crawler_websites cr
        USING target_websites tw
        WHERE cr.website_id = tw.id
      ),
      -- 1. Classifica os websites: tem ou não avaliações nas páginas?
      classified_websites AS (
        SELECT 
          tw.id,
          EXISTS (
            SELECT 1
            FROM pages p
            INNER JOIN evaluations e ON e.page_id = p.id
            WHERE p.website_id = tw.id
          ) AS has_evaluations
        FROM target_websites tw
      ),
      -- 2. Limpeza prévia de dependências para HARD DELETE
      hard_targets AS (
        SELECT cw.id FROM classified_websites cw WHERE cw.has_evaluations = FALSE
      ),
      hard_target_pages AS (
        SELECT p.id 
        FROM pages p 
        WHERE p.website_id IN (SELECT id FROM hard_targets)
      ),
      deleted_contexts AS (
        DELETE FROM page_contexts pc
        USING hard_target_pages htp
        WHERE pc.page_id = htp.id
        RETURNING pc.page_id
      ),
      deleted_pages AS (
        DELETE FROM pages p
        USING hard_targets ht
        WHERE p.website_id = ht.id
        RETURNING p.id
      ),
      hard_deleted_websites AS (
        DELETE FROM websites w
        USING hard_targets ht
        WHERE w.id = ht.id
        RETURNING w.id
      ),
      -- 3. SOFT DELETE para websites com histórico de avaliações
      soft_targets AS (
        SELECT cw.id FROM classified_websites cw WHERE cw.has_evaluations = TRUE
      ),
      soft_deleted_pages AS (
        UPDATE pages p
        SET 
          deleted_at = CURRENT_TIMESTAMP,
          deleted_by_id = $2::int,
          updated_by_id = $2::int
        FROM soft_targets st
        WHERE p.website_id = st.id
          AND p.deleted_at IS NULL
        RETURNING p.id
      ),
      soft_deleted_websites AS (
        UPDATE websites w
        SET 
          deleted_at = CURRENT_TIMESTAMP,
          deleted_by_id = $2::int,
          updated_by_id = $2::int
        FROM soft_targets st
        WHERE w.id = st.id
        RETURNING w.id
      )
      SELECT 
        ARRAY(SELECT id FROM hard_deleted_websites) AS hard_deleted_ids,
        ARRAY(SELECT id FROM soft_deleted_websites) AS soft_deleted_ids;
    `;

      const result = await queryRunner.query(query, [websiteIds, securityContext.user.id ?? null]);

      const hardDeletedIds: number[] = result[0]?.hard_deleted_ids ?? [];
      const softDeletedIds: number[] = result[0]?.soft_deleted_ids ?? [];
      const affectedIds = [...hardDeletedIds, ...softDeletedIds];

      if (affectedIds.length > 0) {
        // Dispara o evento apenas para os recursos que sofreram mutação
        await this.outboxService.putInOutbox(queryRunner.manager, {
          aggregateType: FGA_RESOURCE.WEBSITE,
          aggregateId: affectedIds[0],
          action: AUTHORIZATION_ACTION.WEBSITE_DELETE,
          eventType: AuthorizationEvent.AUTHORIZATION,
          payload: {
            resourceType: FGA_RESOURCE.WEBSITE,
            resourceId: affectedIds[0],
            action: AUTHORIZATION_ACTION.WEBSITE_DELETE,
            websiteIds: affectedIds,
            hardDeletedIds,
            softDeletedIds,
          },
        });
      }

      return { hardDeletedIds, softDeletedIds };
    });
  }

  public changeWebsiteUrl(
    website: Website,
    baseUrl: string,
    securityContext: SecurityContext,
  ): Promise<Website> {
    baseUrl = toCanonicalBaseUrl(baseUrl);

    return this.runInTransaction(async (queryRunner) => {
      // Includes soft deleted websites, which keep their base URL
      const taken = await queryRunner.manager.existsBy(Website, { baseUrl, id: Not(website.id) });
      if (taken) {
        throw new ConflictException(`A website with the base URL ${baseUrl} already exists`);
      }

      await queryRunner.query(
        `UPDATE pages
        SET archived_at = NOW()
        WHERE website_id = $1 
          AND url <> $2 
          AND archived_at IS NULL;`,
        [website.id, baseUrl],
      );

      await queryRunner.query(
        `UPDATE pages
        SET archived_at = NULL
        WHERE website_id = $1 
          AND (url = $2 OR url LIKE $2 || '/%')
          AND archived_at IS NOT NULL;`,
        [website.id, baseUrl],
      );

      await queryRunner.query(
        `UPDATE websites
        SET base_url = $1
            , updated_by_id = $3::int
        WHERE id = $2;`,
        [baseUrl, website.id, securityContext.user.id ?? null],
      );

      return queryRunner.manager.findOneByOrFail(Website, { id: website.id });
    });
  }
}
