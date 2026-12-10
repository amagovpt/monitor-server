import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';

import { comparePasswordHash } from 'src/common/security';
import { AuthenticatedUser, RoleSlug } from 'src/core/authentication/interfaces/types';
import { AUTHORIZATION_ACTION } from 'src/core/authorization/registry/registry.keys';
import { dbErrorResponse } from 'test/db/filter-response';
import { setupUserHarness } from 'test/harnesses/user.test-harness';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { PermissionLevel, User } from './user.entity';

const PASSWORD = 'Str0ng!pass';
const NEW_PASSWORD = 'An0ther!pass';

/** Creation, passwords, role and permission changes, with their authorization events. */
describe('Users: accounts (Postgres)', () => {
  const h = setupUserHarness();
  let admin: AuthenticatedUser;

  beforeEach(async () => {
    const { id, username } = await h.newUser({ role: RoleSlug.ADMIN });
    admin = { id, username } as AuthenticatedUser;
  });

  const userCount = () => h.dataSource.getRepository(User).count();

  describe('createUser', () => {
    const dto = (data: Partial<CreateUserDto> = {}): CreateUserDto => ({
      username: 'maria',
      password: PASSWORD,
      role: RoleSlug.MONITOR,
      permission: PermissionLevel.EDITOR,
      ccNumber: '12345678',
      ...data,
    });

    it('stores the user with its role, permission and author', async () => {
      const created = await h.service.createUser(admin, dto());

      expect(await h.findUser(created.id)).toMatchObject({
        username: 'maria',
        ccNumber: '12345678',
        roleId: h.roleIds[RoleSlug.MONITOR],
        permission: PermissionLevel.EDITOR,
        createdById: admin.id,
        uniqueHash: expect.any(String),
      });
    });

    it('stores only the hash of the password, and never returns it', async () => {
      const created = await h.service.createUser(admin, dto());

      const { password } = (await h.findUser(created.id))!;
      expect(password).not.toBe(PASSWORD);
      expect(await comparePasswordHash(PASSWORD, password)).toBe(true);
      expect(created).not.toHaveProperty('password');
      expect(created).not.toHaveProperty('uniqueHash');
    });

    it('queues the authorization of the new user', async () => {
      const { id } = await h.service.createUser(admin, dto());

      expect(await h.events()).toEqual([
        {
          action: AUTHORIZATION_ACTION.USER_CREATE,
          resourceType: 'user',
          resourceId: id,
          userId: id,
          role: RoleSlug.MONITOR,
          permission: PermissionLevel.EDITOR,
        },
      ]);
    });

    it('creates nothing when the event cannot be queued', async () => {
      jest.spyOn(h.outbox, 'putInOutbox').mockRejectedValue(new Error('outbox down'));

      await expect(h.service.createUser(admin, dto())).rejects.toThrow('outbox down');

      expect(await userCount()).toBe(1);
    });

    it('reports every field already in use', async () => {
      await h.service.createUser(admin, dto());

      const error = await h.service.createUser(admin, dto()).catch((e) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect(error.getResponse().fields.map((f: { name: string }) => f.name)).toEqual([
        'ccNumber',
        'username',
      ]);
      expect(await userCount()).toBe(2);
    });
  });

  describe('username uniqueness', () => {
    const create = (username: string) =>
      h.service.createUser(admin, {
        username,
        password: PASSWORD,
        role: RoleSlug.MONITOR,
        permission: PermissionLevel.VIEWER,
      } as CreateUserDto);

    it('ignores the case', async () => {
      await create('Maria');

      const error = await create('MARIA').catch((e) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect(error.getResponse().fields.map((f: { name: string }) => f.name)).toEqual(['username']);
    });

    it('recovers a soft-deleted user whatever the case, taking the new one', async () => {
      const { id } = await create('maria');
      await h.service.delete(id, admin.id);

      const recovered = await create('Maria');

      expect(recovered.id).toBe(id);
      expect((await h.findUser(id))!.username).toBe('Maria');
    });

    it('is also enforced by the database', async () => {
      await h.newUser({ username: 'Maria' });

      const response = await dbErrorResponse(h.newUser({ username: 'maria' }));

      expect(response).toMatchObject({
        statusCode: 409,
        errors: { username: 'A user with the provided username already exists.' },
      });
    });

    it('trims the username', () => {
      expect(plainToInstance(CreateUserDto, { username: '  maria ' }).username).toBe('maria');
    });
  });

  describe('createUser over soft-deleted users', () => {
    const dto = (data: Partial<CreateUserDto> = {}): CreateUserDto => ({
      username: 'maria',
      password: PASSWORD,
      role: RoleSlug.MONITOR,
      permission: PermissionLevel.EDITOR,
      ccNumber: '12345678',
      ...data,
    });
    const removed = async (data: Partial<CreateUserDto> = {}) => {
      const { id } = await h.service.createUser(admin, dto(data));
      await h.service.delete(id, admin.id);
      return id;
    };

    it('recovers the user with the same username, with the new data', async () => {
      const id = await removed();
      const before = (await h.findUser(id))!;

      const created = await h.service.createUser(
        admin,
        dto({ password: NEW_PASSWORD, role: RoleSlug.ADMIN, ccNumber: '999' }),
      );

      expect(created.id).toBe(id);
      const stored = (await h.findUser(id))!;
      expect(stored).toMatchObject({
        deletedAt: null,
        deletedById: null,
        roleId: h.roleIds[RoleSlug.ADMIN],
        ccNumber: '999',
        createdById: admin.id,
        updatedById: admin.id,
      });
      expect(stored.uniqueHash).not.toBe(before.uniqueHash);
      expect(await comparePasswordHash(NEW_PASSWORD, stored.password)).toBe(true);
      expect(await userCount()).toBe(2);
      expect((await h.events()).at(-1)).toMatchObject({
        action: AUTHORIZATION_ACTION.USER_CREATE,
        userId: id,
        role: RoleSlug.ADMIN,
      });
    });

    it('keeps the previous citizen card number when none is given', async () => {
      const id = await removed();

      await h.service.createUser(admin, dto({ ccNumber: undefined }));

      expect((await h.findUser(id))!.ccNumber).toBe('12345678');
    });

    it('moves the citizen card number to a new username', async () => {
      const id = await removed();

      const created = await h.service.createUser(admin, dto({ username: 'other' }));

      expect(created.id).not.toBe(id);
      expect((await h.findUser(created.id))!.ccNumber).toBe('12345678');
      expect((await h.findUser(id))!).toMatchObject({ ccNumber: null, username: 'maria' });
      expect((await h.findUser(id))!.deletedAt).not.toBeNull();
    });

    it('does not recover when the citizen card number belongs to an active user', async () => {
      const id = await removed();
      await h.service.createUser(admin, dto({ username: 'other', ccNumber: '555' }));

      await expect(h.service.createUser(admin, dto({ ccNumber: '555' }))).rejects.toThrow(
        ConflictException,
      );

      expect((await h.findUser(id))!.deletedAt).not.toBeNull();
    });

    it('stays removed when the event cannot be queued', async () => {
      const id = await removed();
      jest.spyOn(h.outbox, 'putInOutbox').mockRejectedValue(new Error('outbox down'));

      await expect(h.service.createUser(admin, dto())).rejects.toThrow('outbox down');

      expect((await h.findUser(id))!.deletedAt).not.toBeNull();
    });
  });

  describe('updateMe (password)', () => {
    const change = (id: number, currentPassword: string, newPassword = NEW_PASSWORD) =>
      h.service.updateMe(id, { currentPassword, newPassword });
    const accepts = async (id: number, password: string) =>
      comparePasswordHash(password, (await h.findUser(id))!.password);

    it('changes the password', async () => {
      const { id } = await h.newUser({ password: PASSWORD });

      const result = await change(id, PASSWORD);

      expect(await accepts(id, NEW_PASSWORD)).toBe(true);
      expect(await accepts(id, PASSWORD)).toBe(false);
      expect(result).not.toHaveProperty('password');
    });

    const hashOf = async (id: number) => (await h.findUser(id))!.uniqueHash;

    it('replaces the unique hash, which ends the sessions already open', async () => {
      const { id } = await h.newUser({ password: PASSWORD });
      const before = await hashOf(id);

      await change(id, PASSWORD);

      expect(await hashOf(id)).not.toBe(before);
    });

    it('keeps the password when the current one is wrong', async () => {
      const { id } = await h.newUser({ password: PASSWORD });

      const before = await hashOf(id);

      await expect(change(id, 'Wr0ng!pass')).rejects.toThrow(UnauthorizedException);

      expect(await accepts(id, PASSWORD)).toBe(true);
      expect(await hashOf(id)).toBe(before);
    });

    it('requires the current password', async () => {
      const { id } = await h.newUser({ password: PASSWORD });

      await expect(change(id, '')).rejects.toThrow(BadRequestException);
    });

    it('changes nothing without a new password', async () => {
      const { id } = await h.newUser({ password: PASSWORD });

      await h.service.updateMe(id, {} as never);

      expect(await accepts(id, PASSWORD)).toBe(true);
    });

    it('throws NotFound for an unknown user', async () => {
      await expect(change(999999, PASSWORD)).rejects.toThrow(NotFoundException);
    });

    it('accepts a current password with surrounding spaces', async () => {
      const spaced = ` ${PASSWORD} `;
      const { id } = await h.service.createUser(admin, {
        username: 'spaced',
        password: spaced,
        role: RoleSlug.MONITOR,
        permission: PermissionLevel.VIEWER,
      } as CreateUserDto);

      await change(id, spaced);
    });
  });

  describe('updateUser', () => {
    const update = (id: number, data: Partial<UpdateUserDto>) =>
      h.service.updateUser(id, data as UpdateUserDto);
    const monitor = (data: { ccNumber?: string } = {}) =>
      h.newUser({ permission: PermissionLevel.VIEWER, ...data });

    it('changes the permission and queues the old and new one', async () => {
      const { id } = await monitor();

      await update(id, { permission: PermissionLevel.MANAGER });

      expect((await h.findUser(id))!.permission).toBe(PermissionLevel.MANAGER);
      expect(await h.events()).toEqual([
        expect.objectContaining({
          action: AUTHORIZATION_ACTION.USER_UPDATE,
          userId: id,
          role: RoleSlug.MONITOR,
          permission: PermissionLevel.VIEWER,
          newPermission: PermissionLevel.MANAGER,
        }),
      ]);
    });

    it('queues the old and new role', async () => {
      const { id } = await monitor();

      const result = await update(id, { role: RoleSlug.ADMIN });

      expect(result.role).toMatchObject({ slug: RoleSlug.ADMIN });
      expect(await h.events()).toEqual([
        expect.objectContaining({ role: RoleSlug.MONITOR, newRole: RoleSlug.ADMIN }),
      ]);
    });

    it('stores the new role', async () => {
      const { id } = await monitor();

      await update(id, { role: RoleSlug.ADMIN });

      expect((await h.findUser(id))!.roleId).toBe(h.roleIds[RoleSlug.ADMIN]);
    });

    it('changes the citizen card number without any authorization event', async () => {
      const { id } = await monitor();

      await update(id, { ccNumber: '999' });

      expect((await h.findUser(id))!.ccNumber).toBe('999');
      expect(await h.events()).toEqual([]);
    });

    it('queues nothing when role and permission stay the same', async () => {
      const { id } = await monitor();

      await update(id, { role: RoleSlug.MONITOR, permission: PermissionLevel.VIEWER });

      expect(await h.events()).toEqual([]);
    });

    it('rejects the citizen card number of another user, but not its own', async () => {
      await monitor({ ccNumber: '111' });
      const { id } = await monitor({ ccNumber: '222' });

      await expect(update(id, { ccNumber: '111' })).rejects.toThrow(BadRequestException);
      await expect(update(id, { ccNumber: '222' })).resolves.toMatchObject({ id });
    });

    it('takes the citizen card number of a soft-deleted user', async () => {
      const gone = await monitor({ ccNumber: '111' });
      await h.service.delete(gone.id, admin.id);
      const { id } = await monitor();

      await update(id, { ccNumber: '111' });

      expect((await h.findUser(id))!.ccNumber).toBe('111');
      expect((await h.findUser(gone.id))!.ccNumber).toBeNull();
    });

    it('changes nothing when the event cannot be queued', async () => {
      const { id } = await monitor();
      jest.spyOn(h.outbox, 'putInOutbox').mockRejectedValue(new Error('outbox down'));

      await expect(update(id, { permission: PermissionLevel.MANAGER })).rejects.toThrow();

      expect((await h.findUser(id))!.permission).toBe(PermissionLevel.VIEWER);
    });

    it('throws NotFound for an unknown user', async () => {
      await expect(update(999999, { ccNumber: '1' })).rejects.toThrow(NotFoundException);
    });
  });
});
