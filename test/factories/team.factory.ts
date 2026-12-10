import { DataSource } from 'typeorm';

import { TeamMembers } from 'src/domains/allocations/relations/team-members/team-members.entity';
import { TeamWebsites } from 'src/domains/allocations/relations/team-websites/team-websites.entity';
import { Team } from 'src/domains/identity/team/team.entity';
import { persist } from './persist';
import { nextSequence } from './sequence';

export function buildTeam(overrides: Partial<Team> = {}): Partial<Team> {
  return { teamName: `Team ${nextSequence()}`, ...overrides };
}

export function createTeam(dataSource: DataSource, overrides: Partial<Team> = {}): Promise<Team> {
  return persist(dataSource, Team, buildTeam(overrides));
}

export async function createTeamMember(
  dataSource: DataSource,
  link: { teamId: number; userId: number },
): Promise<void> {
  await persist(dataSource, TeamMembers, link);
}

export async function createTeamWebsite(
  dataSource: DataSource,
  link: { teamId: number; websiteId: number },
): Promise<void> {
  await persist(dataSource, TeamWebsites, link);
}
