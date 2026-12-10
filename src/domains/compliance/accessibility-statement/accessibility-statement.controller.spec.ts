import {
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { useContainer } from 'class-validator';
import request from 'supertest';

import { JwtAuthGuard } from 'src/core/authentication/guards/jwt-auth.guard';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { FgaService } from 'src/core/authorization/fga.service';
import { MaxOffsetLimitConstraint } from 'src/core/validators/max-limit-pag.validator';
import { AccessibilityStatementController } from './accessibility-statement.controller';
import { AccessibilityStatementService } from './accessibility-statement.service';

/** HTTP layer only: guards, validation and delegation. No database, no OpenFGA. */
describe('AccessibilityStatementController', () => {
  let app: NestExpressApplication;

  const fga = { check: jest.fn() };
  const service = {
    getAll: jest.fn(),
    findById: jest.fn(),
    upsertStatement: jest.fn(),
    deleteById: jest.fn(),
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

  const url = '/accessibility-statement';
  const body = {
    websiteId: 3,
    conformance: 'conformant',
    evidence: 'Report',
    seal: 'gold',
    statementDate: '2025-03-01T00:00:00.000Z',
  };
  type Method = 'get' | 'post' | 'delete';
  const call = (method: Method, path = url, data?: object, role = RoleSlug.ADMIN) =>
    request(app.getHttpServer())[method](path).set('x-role', role).send(data);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AccessibilityStatementController],
      providers: [
        { provide: AccessibilityStatementService, useValue: service },
        { provide: FgaService, useValue: fga },
        { provide: ConfigService, useValue: new ConfigService() },
        MaxOffsetLimitConstraint,
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(fakeJwtGuard)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    useContainer(app, { fallbackOnErrors: true });
    // Same query parser and pipe as main.ts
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

  describe.each([
    ['get', url, 'getAll'],
    ['get', `${url}/5`, 'findById'],
    ['post', url, 'upsertStatement'],
    ['delete', `${url}/5`, 'deleteById'],
  ] as const)('%s %s: access', (method, path, handler) => {
    it('requires authentication', async () => {
      await request(app.getHttpServer())[method](path).expect(401);
    });

    it('is reserved to administrators', async () => {
      await call(method, path, undefined, RoleSlug.MONITOR).expect(403);

      expect(service[handler]).not.toHaveBeenCalled();
    });
  });

  describe.each([
    ['get', `${url}/5`, 'can_view_users'],
    ['post', url, 'can_edit_users'],
    ['delete', `${url}/5`, 'can_manage_users'],
  ] as const)('%s %s: permission', (method, path, permission) => {
    it(`requires ${permission}`, async () => {
      fga.check.mockResolvedValue(false);

      await call(method, path, body).expect(403);

      expect(fga.check).toHaveBeenCalledWith('user:1', permission, 'role:ams');
    });
  });

  // BUG: the list only checks the role, not the permission
  it.failing('requires can_view_users to list', async () => {
    fga.check.mockResolvedValue(false);

    await call('get').expect(403);
  });

  describe('GET', () => {
    it('hands the filters and pagination to the service', async () => {
      await call('get', `${url}?filters[websiteId]=3&pagination[limit]=5`).expect(200);

      expect(service.getAll.mock.calls[0][1]).toMatchObject({
        filters: { websiteId: 3 },
        pagination: { limit: 5, page: 1 },
      });
    });

    // BUG: the repository has this filter, but the DTO does not accept it
    it.failing('accepts filtering and sorting by website title', async () => {
      await call('get', `${url}?filters[websiteTitle]=Home&sorts[websiteTitle]=ASC`).expect(200);
    });

    it('rejects a non-numeric id', async () => {
      await call('get', `${url}/abc`).expect(400);
      await call('delete', `${url}/abc`).expect(400);
    });
  });

  describe('POST', () => {
    // BUG: the body class has no validation decorators, so every property is refused
    it.failing('accepts a valid statement', async () => {
      await call('post', url, body).expect(200);

      expect(service.upsertStatement).toHaveBeenCalled();
    });

    it('rejects unknown properties', async () => {
      await call('post', url, { ...body, hash: 'x' }).expect(400);

      expect(service.upsertStatement).not.toHaveBeenCalled();
    });
  });
});
