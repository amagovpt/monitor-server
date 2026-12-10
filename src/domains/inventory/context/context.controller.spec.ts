import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ExecutionContext, NotFoundException, ValidationPipe } from '@nestjs/common';
import request from 'supertest';

import { JwtAuthGuard } from 'src/core/authentication/guards/jwt-auth.guard';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { FgaService } from 'src/core/authorization/fga.service';
import { ContextController } from './context.controller';
import { ContextService } from './context.service';

/** HTTP layer only: guards and what is returned. */
describe('ContextController', () => {
  let app: NestExpressApplication;
  const service = { findAll: jest.fn(), findByCode: jest.fn() };
  // As the entity comes from the database, with a column that is not part of the DTO
  const ams = { id: 1, code: 'AMS', name: 'AccessMonitor', description: null, internal: 'x' };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ContextController],
      providers: [
        { provide: ContextService, useValue: service },
        { provide: FgaService, useValue: { check: jest.fn() } },
        { provide: ConfigService, useValue: new ConfigService() },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          const req = ctx.switchToHttp().getRequest();
          req.user = { id: 7, role_slug: req.headers['x-role'] };
          return true;
        },
      })
      .compile();
    app = moduleRef.createNestApplication();
    // As in main.ts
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
    service.findAll.mockResolvedValue([ams]);
    service.findByCode.mockResolvedValue(ams);
  });

  const get = (url: string, role = RoleSlug.ADMIN) =>
    request(app.getHttpServer()).get(url).set('x-role', role);

  it('lists the contexts, with only the fields of the DTO', async () => {
    await get('/contexts').expect(200, [
      { id: 1, code: 'AMS', name: 'AccessMonitor', description: null },
    ]);
  });

  it('gets a context by its code, with only the fields of the DTO', async () => {
    await get('/contexts/AMS').expect(200, {
      id: 1,
      code: 'AMS',
      name: 'AccessMonitor',
      description: null,
    });

    expect(service.findByCode).toHaveBeenCalledWith('AMS');
  });

  it.each(['AMS', 'MONITOR', 'OBSERVATORY'])('accepts the code %s', async (code) => {
    await get(`/contexts/${code}`).expect(200);

    expect(service.findByCode).toHaveBeenCalledWith(code);
  });

  it('answers 404 for a context that is missing from the database', async () => {
    service.findByCode.mockRejectedValue(new NotFoundException('not found'));

    await get('/contexts/OBSERVATORY').expect(404);
  });

  it.each([
    ['an unknown code', 'XX'],
    ['a code in lower case', 'ams'],
    ['SQL', encodeURIComponent("AMS'; DROP TABLE contexts;--")],
    ['a very long string', 'A'.repeat(500)],
  ])('refuses %s, without reaching the service', async (_name, code) => {
    const response = await get(`/contexts/${code}`).expect(400);

    expect(JSON.stringify(response.body)).not.toContain('DROP');
    expect(service.findByCode).not.toHaveBeenCalled();
  });

  it('is forbidden for a monitor user', async () => {
    await get('/contexts', RoleSlug.MONITOR).expect(403);
    await get('/contexts/AMS', RoleSlug.MONITOR).expect(403);

    expect(service.findAll).not.toHaveBeenCalled();
    expect(service.findByCode).not.toHaveBeenCalled();
  });
});
