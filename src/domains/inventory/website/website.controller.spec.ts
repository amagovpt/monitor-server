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

import { JwtAuthGuard } from 'src/core/authentication/guards/jwt-auth.guard';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { FgaService } from 'src/core/authorization/fga.service';
import { MaxOffsetLimitConstraint } from 'src/core/validators/max-limit-pag.validator';
import { WebsiteController } from './website.controller';
import { WebsiteService } from './website.service';

type Method = 'get' | 'post' | 'patch' | 'delete';

/** HTTP layer only: guards, validation and delegation. No database, no OpenFGA. */
describe('WebsiteController', () => {
  let app: NestExpressApplication;

  const fga = { check: jest.fn() };
  const service = {
    findMany: jest.fn(),
    findOne: jest.fn(),
    createWebsite: jest.fn(),
    update: jest.fn(),
    changeWebsiteUrl: jest.fn(),
    delete: jest.fn(),
    changeWebsiteContexts: jest.fn(),
  };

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
      controllers: [WebsiteController],
      providers: [
        MaxOffsetLimitConstraint,
        { provide: WebsiteService, useValue: service },
        { provide: FgaService, useValue: fga },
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

  const site = { title: 'New site', baseUrl: 'https://new.test' };

  describe.each([
    ['get', '/websites/7', undefined, 200, 'findOne', 'can_view', 'website:7'],
    ['post', '/websites', site, 201, 'createWebsite', 'can_manage_users', 'role:ams'],
    ['patch', '/websites/7', { title: 'x' }, 200, 'update', 'can_edit_users', 'role:ams'],
    [
      'patch',
      '/websites/7/url',
      { baseUrl: site.baseUrl },
      200,
      'changeWebsiteUrl',
      'can_manage_users',
      'role:ams',
    ],
    ['delete', '/websites', { websiteIds: [7] }, 200, 'delete', 'can_manage_users', 'role:ams'],
    [
      'post',
      '/websites/7/contexts',
      { contexts: ['AMS'] },
      201,
      'changeWebsiteContexts',
      'can_manage_users',
      'role:ams',
    ],
  ] as const)('%s %s', (method, url, body, status, handler, permission, object) => {
    it(`requires ${permission} on ${object}`, async () => {
      await call(method, url, body).expect(status);

      expect(fga.check).toHaveBeenCalledWith('user:1', permission, object);
      expect(service[handler]).toHaveBeenCalled();
    });

    it('is forbidden when the permission check fails', async () => {
      fga.check.mockResolvedValue(false);

      await call(method, url, body).expect(403);

      expect(service[handler]).not.toHaveBeenCalled();
    });

    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())[method](url).send(body).expect(401);
    });
  });

  it.each([
    ['post', '/websites', site],
    ['patch', '/websites/7', { title: 'x' }],
    ['patch', '/websites/7/url', { baseUrl: site.baseUrl }],
    ['delete', '/websites', { websiteIds: [7] }],
    ['post', '/websites/7/contexts', { contexts: ['AMS'] }],
  ] as const)('forbids a monitor to %s %s, whatever OpenFGA says', async (method, url, body) => {
    await call(method, url, body, RoleSlug.MONITOR).expect(403);
  });

  describe('GET /websites', () => {
    it('passes the parsed query to the service', async () => {
      await call('get', '/websites?contexts[]=MONITOR&filters[ids][]=3&pagination[limit]=2').expect(
        200,
      );

      expect(service.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          filters: expect.objectContaining({ ids: [3] }),
          pagination: expect.objectContaining({ limit: 2 }),
        }),
        ['MONITOR'],
        expect.anything(),
      );
    });

    it('forbids a monitor from asking for the AMS context', async () => {
      await call('get', '/websites?contexts[]=AMS', undefined, RoleSlug.MONITOR).expect(403);
    });
  });

  it.each([
    ['get', '/websites?filters[searchTerm]=abc', undefined],
    ['get', '/websites?filters[tagId]=0', undefined],
    ['get', '/websites?contexts[]=NOPE', undefined],
    ['get', '/websites?sorts[title]=sideways', undefined],
    ['get', '/websites?pagination[limit]=101', undefined],
    ['get', '/websites?unknown=1', undefined],
    ['post', '/websites', { baseUrl: site.baseUrl }],
    ['post', '/websites', { title: site.title }],
    ['post', '/websites', { ...site, baseUrl: 'nope' }],
    ['post', '/websites', { ...site, institutionId: 0 }],
    ['post', '/websites', { ...site, isInObservatory: true }],
    ['patch', '/websites/7', { baseUrl: site.baseUrl }],
    ['patch', '/websites/7/url', { baseUrl: 'nope' }],
    ['patch', '/websites/7/url', { baseUrl: 'ftp://new.test' }],
    ['patch', '/websites/7/url', { baseUrl: 'new.test' }],
    ['delete', '/websites', { websiteIds: [0] }],
    ['delete', '/websites', { websiteIds: ['abc'] }],
    ['delete', '/websites', { websiteIds: 1 }],
    ['post', '/websites/7/contexts', { contexts: ['NOPE'] }],
    // an empty list would leave the website with no context at all
    ['post', '/websites/7/contexts', { contexts: [] }],
    ['post', '/websites/7/contexts', { contexts: 'AMS' }],
    ['post', '/websites/7/contexts', {}],
  ] as const)('answers 400 to %s %s %j', async (method, url, body) => {
    await call(method, url, body).expect(400);
  });
});
