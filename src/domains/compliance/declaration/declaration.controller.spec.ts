import {
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

import { JwtAuthGuard } from 'src/core/authentication/guards/jwt-auth.guard';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { FgaService } from 'src/core/authorization/fga.service';
import { AuditStatus } from 'src/common/enums/audit-status.enum';
import { WebsiteDeclarationController } from './declaration.controller';
import { WebsiteDeclarationService } from './declaration.service';

/** HTTP layer only: guards, validation and delegation. No database, no OpenFGA. */
describe('WebsiteDeclarationController', () => {
  let app: NestExpressApplication;

  const fga = { check: jest.fn() };
  const service = { getDeclarationByWebsiteId: jest.fn(), upsertDeclaration: jest.fn() };

  /** Replaces the JWT validation: the `x-role` header selects the role of the user. */
  const fakeJwtGuard: CanActivate = {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest();
      if (!req.headers['x-role']) throw new UnauthorizedException();
      req.user = { id: 1, role_slug: req.headers['x-role'] };
      return true;
    },
  };

  const url = '/websites/3/declaration';
  const body = { status: AuditStatus.CONFORME, dateDeclaration: '2025-03-01T00:00:00.000Z' };
  const call = (method: 'get' | 'put', path = url, data?: object, role = RoleSlug.ADMIN) =>
    request(app.getHttpServer())[method](path).set('x-role', role).send(data);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [WebsiteDeclarationController],
      providers: [
        { provide: WebsiteDeclarationService, useValue: service },
        { provide: FgaService, useValue: fga },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(fakeJwtGuard)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    // Same pipe as main.ts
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
    ['get', undefined, 'getDeclarationByWebsiteId', 'can_view_users'],
    ['put', body, 'upsertDeclaration', 'can_edit_users'],
  ] as const)('%s /websites/:websiteId/declaration', (method, data, handler, permission) => {
    it(`requires ${permission} on role:ams`, async () => {
      await call(method, url, data).expect(200);

      expect(fga.check).toHaveBeenCalledWith('user:1', permission, 'role:ams');
      expect(service[handler]).toHaveBeenCalled();
    });

    it('is forbidden when the permission check fails', async () => {
      fga.check.mockResolvedValue(false);

      await call(method, url, data).expect(403);

      expect(service[handler]).not.toHaveBeenCalled();
    });

    it('is forbidden for a monitor', async () => {
      await call(method, url, data, RoleSlug.MONITOR).expect(403);

      expect(service[handler]).not.toHaveBeenCalled();
    });

    it('rejects an unauthenticated request', async () => {
      await request(app.getHttpServer())[method](url).send(data).expect(401);
    });

    it('rejects a website id that is not a number', async () => {
      await call(method, '/websites/abc/declaration', data).expect(400);
    });
  });

  it('passes the website id to the read', async () => {
    await call('get').expect(200);

    expect(service.getDeclarationByWebsiteId).toHaveBeenCalledWith(3);
  });

  it('passes the website, value, date and user to the upsert', async () => {
    await call('put', url, body).expect(200);

    expect(service.upsertDeclaration).toHaveBeenCalledWith(
      3,
      AuditStatus.CONFORME,
      new Date(body.dateDeclaration),
      1,
    );
  });

  it.each([
    [{ ...body, status: undefined }],
    [{ ...body, status: 'OTHER' }],
    [{ ...body, dateDeclaration: undefined }],
    [{ ...body, dateDeclaration: 'yesterday' }],
    [{ ...body, websiteId: 4 }],
  ])('answers 400 to %j', async (data) => {
    await call('put', url, data).expect(400);

    expect(service.upsertDeclaration).not.toHaveBeenCalled();
  });
});
