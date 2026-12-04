import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BaseTransactionalRepository } from '@common/repositories/base-transactional.repository';
import { FilterMap, SortingMap } from '@common/repositories/base.repository';
import { BaseFilter, BasePagination, BaseSort, SortCriteria } from 'src/common/interfaces/types';
import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { ConfigService } from '@nestjs/config';
import { Team } from '../team.entity';
import { OutboxService } from 'src/core/outbox/outbox.service';
import { FGA_RESOURCE } from 'src/core/authorization/types/fga.types';
import { AuthorizationEvent } from 'src/core/authorization/queue/payload.types';
import { AUTHORIZATION_ACTION } from 'src/core/authorization/registry/registry.keys';
import { detachOrphanWebsitesFromMonitorContext } from 'src/domains/allocations/relations/website-monitor-context.sync';

export interface TeamFilter extends BaseFilter, Pick<Team, 'id' | 'teamName'> {
  id: number;
  teamName: string;
  searchTerm: string;
}

export interface TeamSorting extends BaseSort {
  id: SortCriteria;
  teamName: SortCriteria;
  createdAt: SortCriteria;
  updatedAt: SortCriteria;
  usersCount: SortCriteria;
  websitesCount: SortCriteria;
}

@Injectable()
export class TeamRepository extends BaseTransactionalRepository<
  Team,
  TeamFilter,
  TeamSorting,
  BasePagination
> {
  constructor(
    @InjectRepository(Team) private readonly ormRepo: Repository<Team>,
    protected readonly logger: AppLoggerService,
    protected readonly configService: ConfigService,
    protected readonly outboxService: OutboxService,
  ) {
    super(ormRepo, logger, configService);
    this.logger.setContext(TeamRepository.name);
  }
  protected readonly alias = 'team';

  protected readonly filterMap: FilterMap<TeamFilter, Team> = {
    ids: (query, ids) => ids?.length && query.andWhere(`${this.alias}.id IN (:...ids)`, { ids }),
    id: (query, id) => query.andWhere(`${this.alias}.id = :id`, { id }),
    teamName: (query, teamName) =>
      query.andWhere(`${this.alias}.teamName = :teamName`, { teamName }),
    searchTerm: (query, term) =>
      query.andWhere(`(${this.alias}.teamName ILIKE :term)`, { term: `%${term}%` }),
  };

  // The counts are virtual columns: they only exist under the alias given to them in the SELECT
  protected readonly sortMap: SortingMap<TeamSorting, Team> = {
    id: (query, order) => query.addOrderBy(`${this.alias}.id`, order),
    teamName: (query, order) => query.addOrderBy(`${this.alias}.teamName`, order),
    createdAt: (query, order) => query.addOrderBy(`${this.alias}.createdAt`, order),
    updatedAt: (query, order) => query.addOrderBy(`${this.alias}.updatedAt`, order),
    usersCount: (query, order) => query.addOrderBy(`"${this.alias}_usersCount"`, order),
    websitesCount: (query, order) => query.addOrderBy(`"${this.alias}_websitesCount"`, order),
  };

  public createTeam(teamName: string, actorId: number): Promise<Team> {
    return this.runInTransaction(async (queryRunner) => {
      const manager = queryRunner.manager;
      const team = new Team();
      team.teamName = teamName;
      team.createdById = actorId;

      const savedTeam = await manager.save(Team, team);

      await this.outboxService.putInOutbox(queryRunner.manager, {
        aggregateType: FGA_RESOURCE.TEAM,
        aggregateId: savedTeam.id,
        action: AUTHORIZATION_ACTION.TEAM_CREATE,
        eventType: AuthorizationEvent.AUTHORIZATION,
        payload: {
          resourceType: FGA_RESOURCE.TEAM,
          resourceId: savedTeam.id,
          action: AUTHORIZATION_ACTION.TEAM_CREATE,
          teamId: savedTeam.id,
        },
      });
      return savedTeam;
    });
  }

  public deleteTeam(id: number): Promise<void> {
    return this.runInTransaction(async (queryRunner) => {
      const manager = queryRunner.manager;
      // The lock blocks concurrent assignments to this team until the transaction ends.
      const team = await manager.findOne(Team, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!team) {
        throw new NotFoundException(`Team with id ${id} not found.`);
      }
      const usersTeamRaw: Array<{ user_id: number }> = await manager.query(
        `SELECT user_id FROM team_member WHERE team_id = $1`,
        [id],
      );
      const websitesTeamRaw: Array<{ website_id: number }> = await manager.query(
        `SELECT website_id FROM team_websites WHERE team_id = $1`,
        [id],
      );
      const websiteIds = websitesTeamRaw.map((row) => row.website_id);
      const userIds = usersTeamRaw.map((user) => user.user_id);
      const updateResult = await queryRunner.manager.delete(Team, id);
      if (updateResult.affected === 0) {
        throw new Error(`Team with id ${id} not found.`);
      }

      // The delete cascaded to team_websites, so orphans can now be detected.
      await detachOrphanWebsitesFromMonitorContext(manager, websiteIds);

      await this.outboxService.putInOutbox(queryRunner.manager, {
        aggregateType: FGA_RESOURCE.TEAM,
        aggregateId: team.id,
        action: AUTHORIZATION_ACTION.TEAM_DELETE,
        eventType: AuthorizationEvent.AUTHORIZATION,
        payload: {
          resourceType: FGA_RESOURCE.TEAM,
          resourceId: team.id,
          action: AUTHORIZATION_ACTION.TEAM_DELETE,
          teamId: team.id,
          websiteIds,
          userIds,
        },
      });
    });
  }
}
