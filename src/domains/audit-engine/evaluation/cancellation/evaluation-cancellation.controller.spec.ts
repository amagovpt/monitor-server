import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ExecutionContext, ValidationPipe } from '@nestjs/common';
import request from 'supertest';

import { JwtAuthGuard } from 'src/core/authentication/guards/jwt-auth.guard';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { FgaService } from 'src/core/authorization/fga.service';
import { EvaluationCancellationController } from './evaluation-cancellation.controller';
import { EvaluationCancellationService } from './evaluation-cancellation.service';

/** HTTP layer only: guards, parameter and delegation. */
describe('POST /queues/evaluations/:queue/cancel', () => {
  let app: NestExpressApplication;
  const fga = { check: jest.fn() };
  const service = { cancel: jest.fn(), cancelTargets: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [EvaluationCancellationController],
      providers: [
        { provide: EvaluationCancellationService, useValue: service },
        { provide: FgaService, useValue: fga },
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
    fga.check.mockResolvedValue(true);
    service.cancel.mockResolvedValue({ cancelled: 3 });
    service.cancelTargets.mockResolvedValue({ websites: 1, pages: 2, running: 0 });
  });

  const cancel = (queue: string, role = RoleSlug.ADMIN) =>
    request(app.getHttpServer()).post(`/queues/evaluations/${queue}/cancel`).set('x-role', role);

  it.each(['ams', 'monitor', 'quarterly'])('cancels the %s queue for a manager', async (queue) => {
    await cancel(queue).expect(200, { cancelled: 3 });

    expect(service.cancel).toHaveBeenCalledWith(queue, 7);
    expect(fga.check).toHaveBeenCalledWith('user:7', 'can_manage_users', 'role:ams');
  });

  it('refuses an unknown queue', async () => {
    await cancel('public').expect(400);
    expect(service.cancel).not.toHaveBeenCalled();
  });

  it('is forbidden without the permission, and for a monitor user', async () => {
    await cancel('monitor', RoleSlug.MONITOR).expect(403);
    fga.check.mockResolvedValue(false);
    await cancel('ams').expect(403);
    expect(service.cancel).not.toHaveBeenCalled();
  });

  describe('POST /queues/evaluations/:queue/cancel-targets', () => {
    const cancelTargets = (body: object, queue = 'ams', role = RoleSlug.ADMIN) =>
      request(app.getHttpServer())
        .post(`/queues/evaluations/${queue}/cancel-targets`)
        .set('x-role', role)
        .send(body);

    it.each(['DIRECTORY', 'INSTITUTION', 'TAGS', 'WEBSITE', 'PAGE'])(
      'cancels the %s targets for a manager',
      async (triggerType) => {
        await cancelTargets({ triggerType, targetIds: [3, 5] }).expect(200, {
          websites: 1,
          pages: 2,
          running: 0,
        });

        expect(service.cancelTargets).toHaveBeenCalledWith('ams', triggerType, [3, 5], 7);
      },
    );

    it.each([
      ['GLOBAL, which is the whole queue', { triggerType: 'GLOBAL', targetIds: [1] }],
      ['an unknown type', { triggerType: 'USER', targetIds: [1] }],
      ['no targets', { triggerType: 'PAGE' }],
      ['an empty list of targets', { triggerType: 'PAGE', targetIds: [] }],
      ['a target that is not a positive integer', { triggerType: 'PAGE', targetIds: [0] }],
      ['a target that is not a number', { triggerType: 'PAGE', targetIds: ['a'] }],
      ['an empty body', {}],
    ])('refuses %s, and cancels nothing', async (_name, body) => {
      await cancelTargets(body).expect(400);
      expect(service.cancelTargets).not.toHaveBeenCalled();
    });

    it('refuses an unknown queue', async () => {
      await cancelTargets({ triggerType: 'PAGE', targetIds: [1] }, 'public').expect(400);
      expect(service.cancelTargets).not.toHaveBeenCalled();
    });

    it('is forbidden without the permission, and for a monitor user', async () => {
      const body = { triggerType: 'PAGE', targetIds: [1] };
      await cancelTargets(body, 'monitor', RoleSlug.MONITOR).expect(403);
      fga.check.mockResolvedValue(false);
      await cancelTargets(body).expect(403);
      expect(service.cancelTargets).not.toHaveBeenCalled();
    });
  });
});
