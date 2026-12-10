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
import { PageController } from './page.controller';
import { PageService } from './page.service';

type Method = 'get' | 'post' | 'delete';

/** A multipart upload instead of a JSON body. */
const file = (filename: string) => ({ filename });

/** HTTP layer only: guards, validation and delegation. No database, no OpenFGA. */
describe('PageController', () => {
  let app: NestExpressApplication;

  const fga = { check: jest.fn() };
  const service = {
    findAll: jest.fn(),
    findPageById: jest.fn(),
    create: jest.fn(),
    createFromSitemap: jest.fn(),
    handlePageRemoval: jest.fn(),
    handleWebsitePageRemoval: jest.fn(),
    changePageContexts: jest.fn(),
    toggleObservatoryStatus: jest.fn(),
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

  function send(method: Method, url: string, body?: object) {
    const test = request(app.getHttpServer())[method](url);
    if (body && 'filename' in body) {
      return test.attach('file', Buffer.from('https://a.test/'), String(body.filename));
    }
    return test.send(body);
  }

  const call = (method: Method, url: string, body?: object, role = RoleSlug.ADMIN) =>
    send(method, url, body).set('x-role', role);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PageController],
      providers: [
        MaxOffsetLimitConstraint,
        { provide: PageService, useValue: service },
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

  const pageIds = { pageIds: [3] };
  const pages = { pagesUrl: ['https://a.test/x'] };
  const contexts = { pageIds: [3], contexts: ['AMS'] };

  const routes = [
    ['get', '/pages/website/7/page/3', undefined, 200, 'findPageById', 'can_view', 'website:7'],
    ['post', '/pages/website/7/page', pages, 201, 'create', 'can_edit', 'website:7'],
    [
      'post',
      '/pages/website/7/sitemap',
      file('s.txt'),
      201,
      'createFromSitemap',
      'can_edit',
      'website:7',
    ],
    ['delete', '/pages', pageIds, 200, 'handlePageRemoval', 'can_manage_users', 'role:ams'],
    [
      'delete',
      '/pages/website/7',
      pageIds,
      200,
      'handleWebsitePageRemoval',
      'can_manage_users',
      'role:ams',
    ],
    [
      'post',
      '/pages/contexts',
      contexts,
      201,
      'changePageContexts',
      'can_manage_users',
      'role:ams',
    ],
    [
      'post',
      '/pages/website/7/page/3/toggle-observatory',
      undefined,
      201,
      'toggleObservatoryStatus',
      'can_manage_users',
      'role:ams',
    ],
  ] as const;

  describe.each(routes)('%s %s', (method, url, body, status, handler, permission, object) => {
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
  });

  // Without a file: the 401 is answered before the upload is read
  it.each([['get', '/pages'] as const, ...routes.map((r) => [r[0], r[1]] as const)])(
    'rejects an unauthenticated %s %s',
    async (method, url) => {
      await send(method, url).expect(401);
    },
  );

  it('also lets the manager of the website remove its pages', async () => {
    fga.check.mockImplementation((_user, permission) => permission === 'can_manage');

    await call('delete', '/pages/website/7', pageIds, RoleSlug.MONITOR).expect(200);

    expect(fga.check).toHaveBeenCalledWith('user:1', 'can_manage', 'website:7');
  });

  it.each([
    ['delete', '/pages', pageIds],
    ['post', '/pages/contexts', contexts],
    ['post', '/pages/website/7/page/3/toggle-observatory', undefined],
  ] as const)('forbids a monitor to %s %s, whatever OpenFGA says', async (method, url, body) => {
    await call(method, url, body, RoleSlug.MONITOR).expect(403);
  });

  describe('GET /pages', () => {
    it('passes the parsed query to the service, hiding archived pages by default', async () => {
      await call(
        'get',
        '/pages?contexts[]=MONITOR&filters[websiteId]=3&pagination[limit]=2',
      ).expect(200);

      expect(service.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          filters: expect.objectContaining({ websiteId: 3, archived: false }),
          pagination: expect.objectContaining({ limit: 2 }),
        }),
        ['MONITOR'],
        expect.anything(),
      );
    });

    it('forbids a monitor from asking for the AMS context', async () => {
      await call('get', '/pages?contexts[]=AMS', undefined, RoleSlug.MONITOR).expect(403);
    });
  });

  it.each([
    ['get', '/pages?contexts[]=NOPE', undefined],
    ['get', '/pages?pagination[page]=0', undefined],
    ['get', '/pages?pagination[limit]=101', undefined],
    ['get', '/pages?sorts[url]=sideways', undefined],
    ['get', '/pages?unknown=1', undefined],
    ['post', '/pages/website/7/page', { pagesUrl: [] }],
    ['post', '/pages/website/7/page', { pagesUrl: ['not a url'] }],
    // The website is the one in the path, which is where the permission is checked
    ['post', '/pages/website/7/page', { ...pages, websiteId: 8 }],
    ['post', '/pages/website/7/sitemap', undefined],
    ['post', '/pages/website/7/sitemap', file('image.png')],
    ['delete', '/pages', { pageIds: [] }],
    ['post', '/pages/contexts', { pageIds: [1], contexts: ['NOPE'] }],
    ['post', '/pages/contexts', { pageIds: [0], contexts: ['AMS'] }],
    ['post', '/pages/contexts', { pageIds: 'x', contexts: ['AMS'] }],
    ['post', '/pages/contexts', { pageIds: [1.5], contexts: ['AMS'] }],
    ['post', '/pages/contexts', { pageIds: [2147483648], contexts: ['AMS'] }],
    // an empty list would take every context of the pages
    ['post', '/pages/contexts', { pageIds: [1], contexts: [] }],
    ['post', '/pages/contexts', { pageIds: [1], contexts: 'AMS' }],
    ['delete', '/pages', { pageIds: [1.5] }],
    ['delete', '/pages', { pageIds: [0] }],
    ['delete', '/pages', { pageIds: [2147483648] }],
    ['get', '/pages?filters[url]=https://x.test', undefined],
    ['delete', '/pages/website/7', {}],
    ['delete', '/pages/website/7', { pageIds: [] }],
    ['delete', '/pages/website/7', { pageIds: ['abc'] }],
    ['delete', '/pages/website/7', { pageIds: 1 }],
    ['delete', '/pages/website/7', { pageIds: [1], websiteId: 2 }],
    ['delete', '/pages/website/abc', pageIds],
  ] as const)('answers 400 to %s %s %j', async (method, url, body) => {
    await call(method, url, body).expect(400);
  });
});
