import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  EntityManager,
  FindOptionsWhere,
  IsNull,
  Not,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import { PermissionLevel, User } from '../user.entity';
import { equalsIgnoringCase } from 'src/common/database/equals-ignoring-case';
import { BaseTransactionalRepository } from '@common/repositories/base-transactional.repository';
import { FilterMap, PaginationResponse, SortingMap } from '@common/repositories/base.repository';
import { BaseFilter, BasePagination, BaseSort, SortCriteria } from 'src/common/interfaces/types';
import { SecurityContext } from 'src/core/authorization/SecurityContext';
import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { ConfigService } from '@nestjs/config';
import { RoleSlug, UserPermission } from 'src/core/authentication/interfaces/types';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { FGA_RESOURCE } from 'src/core/authorization/types/fga.types';
import { AuthorizationEvent } from 'src/core/authorization/queue/payload.types';
import { AUTHORIZATION_ACTION } from 'src/core/authorization/registry/registry.keys';
import { TeamMembers } from 'src/domains/allocations/relations/team-members/team-members.entity';
import { UserWebsite } from 'src/domains/allocations/relations/user-websites/user-websites.entity';
import { detachOrphanWebsitesFromMonitorContext } from 'src/domains/allocations/relations/website-monitor-context.sync';

export interface UserFilter extends BaseFilter, Pick<User, 'id' | 'username'> {
  id: number;
  username: string;
  searchTerm: string;
  role: string;
  permissionLevel: UserPermission;
}

export interface UserSorting extends BaseSort {
  id: SortCriteria;
  username: SortCriteria;
  createdAt: SortCriteria;
  updatedAt: SortCriteria;
  lastLogin: SortCriteria;
  role: SortCriteria;
  permissionLevel: SortCriteria;
}

type UserQueryRequest = {
  filters?: Partial<UserFilter>;
  sortings?: Partial<UserSorting>;
  pagination?: Partial<BasePagination>;
  securityContext: SecurityContext;
};

@Injectable()
export class UserRepository extends BaseTransactionalRepository<User, UserFilter, UserSorting> {
  constructor(
    @InjectRepository(User) private readonly ormRepo: Repository<User>,
    protected readonly logger: AppLoggerService,
    protected readonly configService: ConfigService,
    protected readonly outboxService: OutboxService,
  ) {
    super(ormRepo, logger, configService);
    this.logger.setContext(UserRepository.name);
  }
  protected readonly alias = 'user';

  protected readonly filterMap: FilterMap<UserFilter, User> = {
    ids: (query, ids) => ids?.length && query.andWhere(`${this.alias}.id IN (:...ids)`, { ids }),
    id: (query, id) => query.andWhere(`${this.alias}.id = :id`, { id }),
    username: (query, username) =>
      query.andWhere(`${this.alias}.username = :username`, { username }),
    searchTerm: (query, term) =>
      query.andWhere(`(${this.alias}.username ILIKE :term)`, { term: `%${term}%` }),
    role: (query, role) => query.andWhere(`role.slug = :role`, { role }),
    permissionLevel: (query, permissionLevel) =>
      query.andWhere(`${this.alias}.permission_level = :permissionLevel`, { permissionLevel }),
  };

  protected readonly sortMap: SortingMap<UserSorting, User> = {
    id: (query, order) => query.addOrderBy(`${this.alias}.id`, order),
    username: (query, order) => query.addOrderBy(`${this.alias}.username`, order),
    createdAt: (query, order) => query.addOrderBy(`${this.alias}.createdAt`, order),
    updatedAt: (query, order) => query.addOrderBy(`${this.alias}.updatedAt`, order),
    lastLogin: (query, order) => query.addOrderBy(`${this.alias}.lastLogin`, order),
    role: (query, order) => query.addOrderBy(`role.displayName`, order),
    permissionLevel: (query, order) => query.addOrderBy(`${this.alias}.permission_level`, order),
  };
  async findManyWithMetadata(queryArgs: UserQueryRequest): Promise<PaginationResponse<User>> {
    const { filters, sortings, pagination } = queryArgs;
    const connection = this.getOrmRepository().manager.connection;

    const query = connection.createQueryBuilder().from(User, this.alias);
    const countQuery = connection.createQueryBuilder().from(User, this.alias);

    // 1. PRIMEIRO: Aplicar os Joins necessários em ambas as queries (essencial para que filtros e ordenações por 'role' funcionem)
    this.joinUserRole(query);
    this.joinUserRole(countQuery);

    // 2. SEGUNDO: Aplicar filtros e ordenação dinâmica com as tabelas já ligadas no contexto
    this.applyDynamicFilters(query, filters);
    this.applyDynamicSorting(query, sortings);

    this.applyDynamicFilters(countQuery, filters);
    countQuery.select(`COUNT(${this.alias}.id)`, 'total');

    // 3. TERCEIRO: Definir a projeção dos campos (SELECT) e colunas computadas
    query.select([
      `${this.alias}.id AS id`,
      `${this.alias}.username AS username`,
      `${this.alias}.created_at AS "createdAt"`,
      `${this.alias}.updated_at AS "updatedAt"`,
      `${this.alias}.last_login AS "lastLogin"`,
      `${this.alias}.permission AS "permission"`,
      `json_build_object(
        'id', role.id,
        'displayName', role.display_name,
        'description', role.description
      ) AS role`,
      `( SELECT COUNT(1) FROM team_member TM WHERE TM.user_id = ${this.alias}.id)::int AS "teamCount"`,
      `( SELECT COUNT(1) FROM users_websites UW WHERE UW.user_id = ${this.alias}.id)::int AS "websiteCount"`,
    ]);

    // 4. QUARTO: Paginação e execução paralela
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

  async joinUserRole(query: SelectQueryBuilder<User>): Promise<void> {
    query.leftJoin('roles', 'role', `role.id = ${this.alias}.role_id`);
  }

  async findByUniqueCriteria(criteria: {
    ccNumber?: string;
    username: string;
  }): Promise<User[] | null> {
    const { ccNumber, username } = criteria;

    const whereConditions: FindOptionsWhere<User>[] = [{ username: equalsIgnoringCase(username) }];

    if (ccNumber) {
      whereConditions.push({ ccNumber });
    }

    return this.ormRepo.find({
      where: whereConditions,
    });
  }

  /** The citizen card number of a soft-deleted user does not prevent another one from using it. */
  private async releaseCcNumber(manager: EntityManager, user: User): Promise<void> {
    if (!user.ccNumber) return;

    await manager.update(
      User,
      {
        ccNumber: user.ccNumber,
        deletedAt: Not(IsNull()),
        ...(user.id && { id: Not(user.id) }),
      },
      { ccNumber: null as unknown as string },
    );
  }

  private async queueUserCreation(
    manager: EntityManager,
    userId: number,
    role: RoleSlug,
    permission: PermissionLevel,
  ): Promise<void> {
    await this.outboxService.putInOutbox(manager, {
      aggregateType: FGA_RESOURCE.USER,
      aggregateId: userId,
      eventType: AuthorizationEvent.AUTHORIZATION,
      payload: {
        resourceType: FGA_RESOURCE.USER,
        resourceId: userId,
        action: AUTHORIZATION_ACTION.USER_CREATE,
        userId,
        role,
        permission,
      },
    });
  }

  async createUser(user: User, role: RoleSlug, permission: PermissionLevel): Promise<User> {
    return this.runInTransaction(async (queryRunner) => {
      const manager = queryRunner.manager;
      await this.releaseCcNumber(manager, user);
      const savedUser = await manager.save(User, user);
      await this.queueUserCreation(manager, savedUser.id, role, permission);

      return savedUser;
    });
  }

  /** Brings a soft-deleted user back, saving the given state and authorizing it again. */
  async recoverUser(user: User, role: RoleSlug, permission: PermissionLevel): Promise<User> {
    return this.runInTransaction(async (queryRunner) => {
      const manager = queryRunner.manager;
      await this.releaseCcNumber(manager, user);
      await manager.restore(User, { id: user.id });
      user.deletedAt = null as unknown as Date;
      user.deletedById = null as unknown as number;
      const savedUser = await manager.save(User, user);
      await this.queueUserCreation(manager, savedUser.id, role, permission);

      return savedUser;
    });
  }

  async updateUser(
    user: User,
    options: {
      role: RoleSlug;
      newRoleSlug?: RoleSlug;
      permission: PermissionLevel;
      newPermission?: PermissionLevel;
    },
  ): Promise<User> {
    const hasAuthorizationChanges = Boolean(options.newRoleSlug || options.newPermission);

    return this.runInTransaction(async (queryRunner) => {
      const manager = queryRunner.manager;
      await this.releaseCcNumber(manager, user);
      const updatedUser = await manager.save(User, user);

      if (hasAuthorizationChanges) {
        await this.outboxService.putInOutbox(manager, {
          aggregateType: FGA_RESOURCE.USER,
          aggregateId: updatedUser.id,
          eventType: AuthorizationEvent.AUTHORIZATION,
          payload: {
            action: AUTHORIZATION_ACTION.USER_UPDATE,
            resourceType: FGA_RESOURCE.USER,
            resourceId: updatedUser.id,
            userId: updatedUser.id,
            role: options.role,
            permission: options.permission,
            newRole: options.newRoleSlug,
            newPermission: options.newPermission,
          },
        });
      }

      return updatedUser;
    });
  }

  /**
   * Soft delete: the row stays, so that the username remains taken and the records
   * the user created keep their author. Assignments to websites and teams are removed.
   */
  async deleteUser(userId: number, actorId: number): Promise<void> {
    return this.runInTransaction(async (queryRunner) => {
      const manager = queryRunner.manager;

      // Serializes concurrent changes of this user until the transaction ends.
      await manager
        .createQueryBuilder(User, 'user')
        .where('user.id = :userId', { userId })
        .setLock('pessimistic_write')
        .getOne();

      const assignments = await manager.find(UserWebsite, {
        where: { userId },
        select: ['websiteId'],
      });

      await manager.delete(UserWebsite, { userId });
      await manager.delete(TeamMembers, { userId });

      // Websites (and their pages) with no user nor team left leave the MONITOR context
      await detachOrphanWebsitesFromMonitorContext(
        manager,
        assignments.map((a) => a.websiteId),
      );

      await manager.update(
        User,
        { id: userId },
        { deletedAt: new Date(), deletedById: actorId, updatedById: actorId },
      );

      // Purges every authorization tuple of the user (role, teams and websites)
      await this.outboxService.putInOutbox(manager, {
        aggregateType: FGA_RESOURCE.USER,
        aggregateId: userId,
        eventType: AuthorizationEvent.AUTHORIZATION,
        payload: {
          resourceType: FGA_RESOURCE.USER,
          resourceId: userId,
          action: AUTHORIZATION_ACTION.USER_DELETE,
        },
      });
    });
  }
}
