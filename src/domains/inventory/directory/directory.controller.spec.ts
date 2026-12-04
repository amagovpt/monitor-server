import {
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { useContainer } from 'class-validator';
import request from 'supertest';

import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { JwtAuthGuard } from 'src/core/authentication/guards/jwt-auth.guard';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { FgaService } from 'src/core/authorization/fga.service';
import { MaxOffsetLimitConstraint } from 'src/core/validators/max-limit-pag.validator';
import { DirectoryController } from './directory.controller';
import { DirectoryService } from './directory.service';

type Method = 'get' | 'post' | 'patch' | 'delete';

/** HTTP layer only: guards, validation and delegation. No database, no OpenFGA. */
describe('DirectoryController', () => {
  let app: NestExpressApplication;

  const fga = { check: jest.fn() };
  const service = {
    findAll: jest.fn(),
    getDirectory: jest.fn(),
    createOne: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  };
  const logger = { setContext: jest.fn(), log: jest.fn(), error: jest.fn() };

  /** Replaces the JWT validation: the `x-role` header selects the role of the user. */
  const fakeJwtGuard: CanActivate = {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest();
      if (!req.headers['x-role']) throw new UnauthorizedException();
      req.user = { id: 1, role_slug: req.headers['x-role'] };
      return true;
    },
  };

  const call = (method: Method, url: string, body?: object, role = RoleSlug.ADMIN) =>
    request(app.getHttpServer())[method](url).set('x-role', role).send(body);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [DirectoryController],
      providers: [
        MaxOffsetLimitConstraint,
        { provide: DirectoryService, useValue: service },
        { provide: FgaService, useValue: fga },
        { provide: AppLoggerService, useValue: logger },
        { provide: ConfigService, useValue: new ConfigService() },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(fakeJwtGuard)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    // Same query parser and pipes as main.ts
    useContainer(app, { fallbackOnErrors: true });
    app.set('query parser', 'extended');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
  });

  afterAll(() => app?.close());

  beforeEach(() => {
    jest.clearAllMocks();
    fga.check.mockResolvedValue(true);
  });

  const directory = { name: 'Public', strategy: 'UNION', isInObservatory: false };
  const update = { name: 'New' };

  const routes = [
    ['get', '/directories', undefined, 200, 'findAll'],
    ['get', '/directories/7', undefined, 200, 'getDirectory'],
    ['post', '/directories', directory, 201, 'createOne'],
    ['patch', '/directories/7', update, 200, 'update'],
    ['delete', '/directories/7', undefined, 204, 'delete'],
  ] as const;

  describe.each(routes)('%s %s', (method, url, body, status, handler) => {
    it('is allowed for an admin', async () => {
      await call(method, url, body).expect(status);

      expect(service[handler]).toHaveBeenCalled();
    });

    it('is forbidden for a monitor', async () => {
      await call(method, url, body, RoleSlug.MONITOR).expect(403);

      expect(service[handler]).not.toHaveBeenCalled();
    });

    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())[method](url).send(body).expect(401);
    });
  });

  describe.each([
    ['get', '/directories', undefined, 'findAll', 'can_view_users'],
    ['get', '/directories/7', undefined, 'getDirectory', 'can_view_users'],
    ['post', '/directories', directory, 'createOne', 'can_manage_users'],
    ['patch', '/directories/7', update, 'update', 'can_edit_users'],
    ['delete', '/directories/7', undefined, 'delete', 'can_manage_users'],
  ] as const)('%s %s', (method, url, body, handler, permission) => {
    it(`requires ${permission} on role:ams`, async () => {
      await call(method, url, body);

      expect(fga.check).toHaveBeenCalledWith('user:1', permission, 'role:ams');
    });

    it('is forbidden when the permission check fails', async () => {
      fga.check.mockResolvedValue(false);

      await call(method, url, body).expect(403);

      expect(service[handler]).not.toHaveBeenCalled();
    });
  });

  describe('delegation', () => {
    const user = { user: expect.objectContaining({ id: 1 }) };

    it('passes the parsed query and the user to findAll', async () => {
      await call(
        'get',
        '/directories?filters[searchTerm]=pub&filters[ids][]=3&sorts[id]=DESC&pagination[limit]=2',
      ).expect(200);

      expect(service.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          filters: expect.objectContaining({ searchTerm: 'pub', ids: [3] }),
          sorts: expect.objectContaining({ id: 'DESC' }),
          pagination: expect.objectContaining({ limit: 2 }),
        }),
        user,
      );
    });

    it('passes the id of the path as a number', async () => {
      await call('get', '/directories/7').expect(200);

      expect(service.getDirectory).toHaveBeenCalledWith(7);
    });

    it('passes the body and the user to createOne', async () => {
      await call('post', '/directories', directory).expect(201);

      expect(service.createOne).toHaveBeenCalledWith(expect.objectContaining(directory), user);
    });

    it('passes the id of the path, the body and the user to update', async () => {
      await call('patch', '/directories/7', update).expect(200);

      expect(service.update).toHaveBeenCalledWith(7, expect.objectContaining(update), user);
    });

    it('passes the id of the path to delete', async () => {
      await call('delete', '/directories/7').expect(204);

      expect(service.delete).toHaveBeenCalledWith([7], user);
    });

    it.each([
      ['true', true],
      ['false', false],
    ])('passes filters[isInObservatory]=%s as a boolean', async (raw, expected) => {
      await call('get', `/directories?filters[isInObservatory]=${raw}`).expect(200);

      expect(service.findAll.mock.calls[0][0].filters.isInObservatory).toBe(expected);
    });

    it.each(['id', 'name', 'createdAt'])('accepts sorts[%s]', async (field) => {
      await call('get', `/directories?sorts[${field}]=ASC`).expect(200);
    });
  });

  it.each([
    ['get', '/directories/abc', undefined],
    ['get', '/directories?pagination[page]=0', undefined],
    ['get', '/directories?pagination[limit]=101', undefined],
    ['get', '/directories?sorts[id]=sideways', undefined],
    ['get', '/directories?unknown=1', undefined],
    ['get', '/directories?sorts[tagId]=ASC', undefined],
    ['get', '/directories?filters[isInObservatory]=maybe', undefined],
    ['post', '/directories', { ...directory, name: undefined }],
    ['post', '/directories', { ...directory, name: '' }],
    ['post', '/directories', { ...directory, strategy: undefined }],
    ['post', '/directories', { ...directory, strategy: 'ALL' }],
    ['post', '/directories', { ...directory, isInObservatory: undefined }],
    ['post', '/directories', { ...directory, id: 1 }],
    ['patch', '/directories/7', { ...update, strategy: 'ALL' }],
    ['patch', '/directories/abc', update],
    // The id comes from the path only
    ['patch', '/directories/7', { ...update, directoryId: 8 }],
    ['delete', '/directories/abc', undefined],
  ] as const)('answers 400 to %s %s %j', async (method, url, body) => {
    await call(method, url, body).expect(400);
  });

  it('has no update route without an id in the path', async () => {
    await call('patch', '/directories', update).expect(404);
  });

  it.each([
    ['post', '/directories', directory, 201],
    ['patch', '/directories/7', update, 200],
  ] as const)('limits the name to 255 characters on %s', async (method, url, body, status) => {
    await call(method, url, { ...body, name: 'a'.repeat(255) }).expect(status);
    await call(method, url, { ...body, name: 'a'.repeat(256) }).expect(400);
  });
});
