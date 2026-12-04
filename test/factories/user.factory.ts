import { DataSource } from 'typeorm';

import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { Role } from 'src/domains/identity/role/roles.entity';
import { User } from 'src/domains/identity/user/user.entity';
import { Context } from 'src/domains/inventory/context/context.entity';
import { persist } from './persist';
import { nextSequence } from './sequence';

export function buildUser(overrides: Partial<User> = {}): Partial<User> {
  const n = nextSequence();
  return { username: `user-${n}`, password: 'password', uniqueHash: `hash-${n}`, ...overrides };
}

export function createUser(dataSource: DataSource, overrides: Partial<User> = {}): Promise<User> {
  return persist(dataSource, User, buildUser(overrides));
}

/** A user in the shape the guards put on the request. */
export function buildAuthenticatedUser(
  user: Pick<User, 'id' | 'username'>,
  role: RoleSlug,
  contextId: number,
): AuthenticatedUser {
  const { id, username } = user;
  return { id, username, role_slug: role, context: { id: contextId } as Context };
}

export function buildRole(overrides: Partial<Role> = {}): Partial<Role> {
  const n = nextSequence();
  return { slug: `role-${n}`, displayName: `Role ${n}`, ...overrides };
}

export function createRole(dataSource: DataSource, overrides: Partial<Role> = {}): Promise<Role> {
  return persist(dataSource, Role, buildRole(overrides));
}
