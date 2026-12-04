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
import { InstitutionController } from './institution.controller';
import { InstitutionService } from './institution.service';

type Method = 'get' | 'post' | 'patch' | 'delete';

/** HTTP layer only: guards, validation and delegation. No database, no OpenFGA. */
describe('InstitutionController', () => {
  let app: NestExpressApplication;

  const fga = { check: jest.fn() };
  const service = {
    getOne: jest.fn(),
    findAll: jest.fn(),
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
      controllers: [InstitutionController],
      providers: [
        MaxOffsetLimitConstraint,
        { provide: InstitutionService, useValue: service },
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

  const names = { shortName: 'FCT', longName: 'Foundation' };
  const update = { shortName: 'New' };
  const remove = { institutionId: 7 };

  const routes = [
    ['get', '/institutions', undefined, 200, 'findAll'],
    ['get', '/institutions/7', undefined, 200, 'getOne'],
    ['post', '/institutions', names, 201, 'createOne'],
    ['patch', '/institutions/7', update, 200, 'update'],
    ['delete', '/institutions', remove, 200, 'delete'],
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
    ['get', '/institutions', undefined, 'findAll', 'can_view_users'],
    ['post', '/institutions', names, 'createOne', 'can_manage_users'],
    ['patch', '/institutions/7', update, 'update', 'can_edit_users'],
    ['delete', '/institutions', remove, 'delete', 'can_manage_users'],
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

  describe('GET /institutions/7', () => {
    it('requires can_view_users on role:ams', async () => {
      await call('get', '/institutions/7').expect(200);

      expect(fga.check).toHaveBeenCalledWith('user:1', 'can_view_users', 'role:ams');
    });

    it('is forbidden when the permission check fails', async () => {
      fga.check.mockResolvedValue(false);

      await call('get', '/institutions/7').expect(403);

      expect(service.getOne).not.toHaveBeenCalled();
    });
  });

  describe('delegation', () => {
    it('passes the parsed query to findAll', async () => {
      await call(
        'get',
        '/institutions?filters[searchTerm]=fct&filters[ids][]=3&sorts[shortName]=ASC&pagination[limit]=2',
      ).expect(200);

      expect(service.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          filters: expect.objectContaining({ searchTerm: 'fct', ids: [3] }),
          sorts: expect.objectContaining({ shortName: 'ASC' }),
          pagination: expect.objectContaining({ limit: 2 }),
        }),
      );
    });

    it('passes the id of the path as a number', async () => {
      await call('get', '/institutions/7').expect(200);

      expect(service.getOne).toHaveBeenCalledWith(7);
    });

    it('passes the id of the path and the fields of the body to update', async () => {
      await call('patch', '/institutions/7', update).expect(200);

      expect(service.update).toHaveBeenCalledWith(7, 'New', undefined, {
        user: expect.objectContaining({ id: 1 }),
      });
    });

    it('answers with the updated institution', async () => {
      const updated = { id: 7, shortName: 'New', longName: 'Foundation' };
      service.update.mockResolvedValue(updated);

      const res = await call('patch', '/institutions/7', update).expect(200);

      expect(res.body).toEqual(updated);
    });

    it('passes the authenticated user to createOne', async () => {
      await call('post', '/institutions', names).expect(201);

      expect(service.createOne).toHaveBeenCalledWith(expect.objectContaining(names), {
        user: expect.objectContaining({ id: 1 }),
      });
    });

    it('passes the id of the delete body', async () => {
      await call('delete', '/institutions', remove).expect(200);

      expect(service.delete).toHaveBeenCalledWith(7);
    });
  });

  it.each([
    ['get', '/institutions/abc', undefined],
    ['get', '/institutions?pagination[page]=0', undefined],
    ['get', '/institutions?pagination[limit]=101', undefined],
    ['get', '/institutions?sorts[shortName]=sideways', undefined],
    ['get', '/institutions?filters[unknown]=1', undefined],
    ['get', '/institutions?unknown=1', undefined],
    ['post', '/institutions', { longName: 'Foundation' }],
    ['post', '/institutions', { shortName: 'FCT' }],
    ['post', '/institutions', { shortName: '', longName: 'Foundation' }],
    ['post', '/institutions', { ...names, id: 1 }],
    ['patch', '/institutions/abc', { shortName: 'New' }],
    // The id comes from the path only
    ['patch', '/institutions/7', { institutionId: 8, shortName: 'New' }],
    ['delete', '/institutions', {}],
    ['delete', '/institutions', { institutionId: 0 }],
  ] as const)('answers 400 to %s %s %j', async (method, url, body) => {
    await call(method, url, body).expect(400);
  });

  describe.each([
    ['shortName', 100],
    ['longName', 255],
  ])('%s limit of %i characters', (field, max) => {
    it.each([
      ['post', '/institutions', names, 201],
      ['patch', '/institutions/7', update, 200],
    ] as const)('is enforced on %s', async (method, url, body, status) => {
      await call(method, url, { ...body, [field]: 'a'.repeat(max) }).expect(status);
      await call(method, url, { ...body, [field]: 'a'.repeat(max + 1) }).expect(400);
    });
  });
});
