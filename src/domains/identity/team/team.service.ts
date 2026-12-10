import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Not } from 'typeorm';
import { equalsIgnoringCase } from 'src/common/database/equals-ignoring-case';
import { CreateTeamDTO } from './dto/create-team.dto';
import { TeamDTO } from './dto/team.dto';
import { UpdateTeamDTO } from './dto/update-team.dto';
import { TeamRepository } from './repository/team.repository';
import { plainToInstance } from 'class-transformer';
import { PaginationResponse } from 'src/common/repositories/base.repository';
import { TeamQueryDTO } from './dto/request/team-request.dto';
import { AuthenticatedUser, SecurityContext } from 'src/core/authentication/interfaces/types';

@Injectable()
export class TeamService {
  constructor(private readonly teamRepository: TeamRepository) {}

  async createTeam(actor: AuthenticatedUser, createTeamDTO: CreateTeamDTO): Promise<TeamDTO> {
    await this.assertNameIsFree(createTeamDTO.teamName);

    const savedTeam = await this.teamRepository.createTeam(createTeamDTO.teamName, actor.id);
    return plainToInstance(TeamDTO, savedTeam, { excludeExtraneousValues: true });
  }

  async getTeamById(id: number): Promise<TeamDTO> {
    const team = await this.teamRepository.findById(id);
    if (!team) {
      throw new NotFoundException(`Team with id ${id} not found.`);
    }

    return plainToInstance(TeamDTO, team, { excludeExtraneousValues: true });
  }

  async updateTeam(
    actor: AuthenticatedUser,
    id: number,
    { teamName }: UpdateTeamDTO,
  ): Promise<TeamDTO> {
    await this.getTeamById(id);
    await this.assertNameIsFree(teamName, id);

    await this.teamRepository
      .getOrmRepository()
      .update({ id }, { teamName, updatedById: actor.id });

    return this.getTeamById(id);
  }
  async getAllTeams(
    query: TeamQueryDTO,
    securityContext: SecurityContext,
  ): Promise<PaginationResponse<TeamDTO>> {
    return this.teamRepository.findManyProjected<TeamDTO>(
      {
        filters: query.filters,
        sortings: query.sorts,
        pagination: query.pagination,
        securityContext,
      },
      ['id', 'teamName', 'createdAt', 'updatedAt', 'usersCount', 'websitesCount'],
    );
  }

  async deleteTeam(id: number): Promise<void> {
    await this.teamRepository.deleteTeam(id);
  }

  /** `ownId` is the team being renamed, which may keep its name. */
  private async assertNameIsFree(teamName: string, ownId?: number): Promise<void> {
    const existing = await this.teamRepository.getOrmRepository().findOne({
      where: { teamName: equalsIgnoringCase(teamName), ...(ownId && { id: Not(ownId) }) },
    });
    if (existing) {
      throw new ConflictException(`A team with the name "${teamName}" already exists.`);
    }
  }
}
