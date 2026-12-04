import { CanActivate, ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { JwtAuthGuard } from 'src/core/authentication/guards/jwt-auth.guard';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { FgaService } from 'src/core/authorization/fga.service';
import { DestructionChallengeGuard } from 'src/core/authorization/guards/destruction-challenge.guard';
import { LoggingInterceptor } from 'src/core/log/log.interceptor';
import { EvaluationController } from './evaluation.controller';
import { EvaluationService } from './evaluation.service';

/** Which service operation each removal route calls. Guards, database and OpenFGA are replaced. */
describe('EvaluationController: removal', () => {
  let app: INestApplication;
  const service = { deleteEvaluation: jest.fn(), deleteFrozenEvaluation: jest.fn() };
  const fakeJwtGuard: CanActivate = {
    canActivate(context: ExecutionContext) {
      context.switchToHttp().getRequest().user = { id: 1, role_slug: RoleSlug.ADMIN };
      return true;
    },
  };
  const url = '/evaluations/website/1/page/2/evaluation/3';
  const remove = (path: string) => request(app.getHttpServer()).delete(path).expect(200);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [EvaluationController],
      providers: [
        { provide: EvaluationService, useValue: service },
        { provide: FgaService, useValue: { check: () => Promise.resolve(true) } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(fakeJwtGuard)
      .overrideGuard(DestructionChallengeGuard)
      .useValue({ canActivate: () => true })
      .overrideInterceptor(LoggingInterceptor)
      .useValue({ intercept: (_: unknown, next: { handle(): unknown }) => next.handle() })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
  });

  afterAll(() => app?.close());

  beforeEach(() => jest.clearAllMocks());

  it('removes an evaluation', async () => {
    await remove(url);

    expect(service.deleteEvaluation).toHaveBeenCalledWith(1, 2, 3, expect.anything());
  });

  it('removes a frozen evaluation through its own route', async () => {
    await remove(`${url}/frozen/key`);

    expect(service.deleteFrozenEvaluation).toHaveBeenCalledWith(1, 2, 3, expect.anything());
    expect(service.deleteEvaluation).not.toHaveBeenCalled();
  });
});
