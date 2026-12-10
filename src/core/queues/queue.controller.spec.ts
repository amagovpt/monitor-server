import { CanActivate, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

import { JwtAuthGuard } from 'src/core/authentication/guards/jwt-auth.guard';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { ConfigService } from '@nestjs/config';
import { FgaService } from 'src/core/authorization/fga.service';
import { BoardAccessService } from './board/board-access.service';
import { QueueMetricsService } from './queue-metrics.service';
import { QueuesController } from './queue.controller';

/** HTTP layer only: guards and delegation. No Redis, no OpenFGA. */
describe('QueuesController', () => {
  let app: NestExpressApplication;
  const board = { createTicket: jest.fn() };

  const fga = { check: jest.fn() };
  const metrics = { getEvaluationMetrics: jest.fn() };

  /** Replaces the JWT validation: the `x-role` header selects the role of the user. */
  const fakeJwtGuard: CanActivate = {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest();
      if (!req.headers['x-role']) throw new UnauthorizedException();
      req.user = { id: 1, role_slug: req.headers['x-role'] };
      return true;
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [QueuesController],
      providers: [
        { provide: QueueMetricsService, useValue: metrics },
        { provide: FgaService, useValue: fga },
        { provide: BoardAccessService, useValue: board },
        { provide: ConfigService, useValue: new ConfigService() },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(fakeJwtGuard)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    await app.init();
  });

  afterAll(() => app?.close());

  beforeEach(() => {
    jest.clearAllMocks();
    fga.check.mockResolvedValue(true);
  });

  describe.each([
    ['post', '/queues/board-access', board.createTicket, 'can_manage_users'],
    ['get', '/queues/metrics', metrics.getEvaluationMetrics, 'can_view_users'],
  ] as const)('%s %s', (method, url, handler, permission) => {
    const call = (role = RoleSlug.ADMIN) =>
      request(app.getHttpServer())[method](url).set('x-role', role);

    it(`requires ${permission} on role:ams`, async () => {
      await call().expect(200);

      expect(fga.check).toHaveBeenCalledWith('user:1', permission, 'role:ams');
      expect(handler).toHaveBeenCalled();
    });

    it('is forbidden without the permission, and for a monitor', async () => {
      await call(RoleSlug.MONITOR).expect(403);
      fga.check.mockResolvedValue(false);
      await call().expect(403);

      expect(handler).not.toHaveBeenCalled();
    });
  });
});
