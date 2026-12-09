import { CanActivate, ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import Redis from 'ioredis';
import request from 'supertest';
import { GenericContainer, StartedTestContainer } from 'testcontainers';

import { JwtAuthGuard } from 'src/core/authentication/guards/jwt-auth.guard';
import { RoleSlug } from 'src/core/authentication/interfaces/types';
import { FgaService } from 'src/core/authorization/fga.service';
import { LoggingInterceptor } from 'src/core/log/log.interceptor';
import { REDIS_CLIENT } from 'src/redis/types';
import { EvaluationController } from './evaluation.controller';
import { EvaluationService } from './evaluation.service';

/**
 * DELETE of a frozen evaluation with the real guards (roles, FGA, destruction challenge) and a
 * real Redis. Only the identity, the FGA answer and the service are replaced.
 */
describe('Evaluation controller: frozen removal needs a confirmation (Redis)', () => {
  let container: StartedTestContainer;
  let redis: Redis;
  let app: INestApplication;

  const service = { deleteEvaluation: jest.fn(), deleteFrozenEvaluation: jest.fn() };
  const fga = { check: jest.fn() };
  let user: { id: number; role_slug: RoleSlug };

  const fakeJwtGuard: CanActivate = {
    canActivate(context: ExecutionContext) {
      context.switchToHttp().getRequest().user = user;
      return true;
    },
  };

  const frozenUrl = (evaluationId = 3) =>
    `/evaluations/website/1/page/2/evaluation/${evaluationId}/frozen`;
  const del = (path: string, code?: string) => {
    const req = request(app.getHttpServer()).delete(path);
    return code === undefined ? req : req.set('X-Confirmation-Code', code);
  };
  /** First request: no code, the server answers with the challenge. */
  const askChallenge = async (path = frozenUrl()) => {
    const response = await del(path).expect(428);
    return response.headers['x-destruction-challenge'] as string;
  };
  const challengeKeys = () => redis.keys('delete_challenge:*');

  beforeAll(async () => {
    container = await new GenericContainer('redis:7-alpine').withExposedPorts(6379).start();
    redis = new Redis({ host: container.getHost(), port: container.getMappedPort(6379) });

    const moduleRef = await Test.createTestingModule({
      controllers: [EvaluationController],
      providers: [
        { provide: EvaluationService, useValue: service },
        { provide: FgaService, useValue: fga },
        { provide: REDIS_CLIENT, useValue: redis },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(fakeJwtGuard)
      .overrideInterceptor(LoggingInterceptor)
      .useValue({ intercept: (_: unknown, next: { handle(): unknown }) => next.handle() })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await redis?.quit();
    await container?.stop();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    await redis.flushdb();
    user = { id: 1, role_slug: RoleSlug.ADMIN };
    fga.check.mockResolvedValue(true);
  });

  it('answers 428 with a six digit code and its lifetime, and deletes nothing, on the first request', async () => {
    const response = await del(frozenUrl()).expect(428);

    expect(response.headers['x-destruction-challenge']).toMatch(/^\d{6}$/);
    expect(response.headers['x-challenge-expires-in']).toBe('60');
    expect(response.headers['access-control-expose-headers']).toContain('X-Destruction-Challenge');
    expect(response.body.error).toBe('precondition_required');
    expect(service.deleteFrozenEvaluation).not.toHaveBeenCalled();
  });

  it('deletes when the code from the challenge is sent back', async () => {
    const code = await askChallenge();

    await del(frozenUrl(), code).expect(200);

    expect(service.deleteFrozenEvaluation).toHaveBeenCalledTimes(1);
    expect(service.deleteFrozenEvaluation).toHaveBeenCalledWith(1, 2, 3, expect.anything());
  });

  it('keeps the code for 60 seconds at most', async () => {
    await askChallenge();

    const [key] = await challengeKeys();
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
  });

  it('accepts a code that is used only once: the second use answers 410', async () => {
    const code = await askChallenge();
    await del(frozenUrl(), code).expect(200);

    const again = await del(frozenUrl(), code).expect(410);

    expect(again.body.error).toBe('challenge_expired');
    expect(service.deleteFrozenEvaluation).toHaveBeenCalledTimes(1);
  });

  it('answers 422 for a wrong code, deletes nothing and burns the challenge', async () => {
    const code = await askChallenge();
    const wrong = code === '000000' ? '111111' : '000000';

    const response = await del(frozenUrl(), wrong).expect(422);
    expect(response.body.error).toBe('invalid_confirmation_code');
    expect(service.deleteFrozenEvaluation).not.toHaveBeenCalled();

    // the right code no longer works: a new challenge is needed
    await del(frozenUrl(), code).expect(410);
    expect(service.deleteFrozenEvaluation).not.toHaveBeenCalled();
  });

  it('answers 410 when a code is sent without a challenge having been requested', async () => {
    await del(frozenUrl(), '123456').expect(410);

    expect(service.deleteFrozenEvaluation).not.toHaveBeenCalled();
  });

  it('answers 410 once the challenge has expired', async () => {
    const code = await askChallenge();
    const [key] = await challengeKeys();
    await redis.del(key); // what the 60 seconds would have done

    await del(frozenUrl(), code).expect(410);

    expect(service.deleteFrozenEvaluation).not.toHaveBeenCalled();
  });

  it('ties the code to one evaluation: it does not delete another', async () => {
    const codeFor3 = await askChallenge(frozenUrl(3));

    await del(frozenUrl(4), codeFor3).expect(410);

    expect(service.deleteFrozenEvaluation).not.toHaveBeenCalled();
    // and it is still valid for the evaluation it was issued for
    await del(frozenUrl(3), codeFor3).expect(200);
    expect(service.deleteFrozenEvaluation).toHaveBeenCalledWith(1, 2, 3, expect.anything());
  });

  it('ties the code to one user: another administrator cannot use it', async () => {
    const code = await askChallenge();

    user = { id: 2, role_slug: RoleSlug.ADMIN };
    await del(frozenUrl(), code).expect(410);

    expect(service.deleteFrozenEvaluation).not.toHaveBeenCalled();
  });

  it('accepts the code with spaces around it', async () => {
    const code = await askChallenge();

    await del(frozenUrl(), ` ${code} `).expect(200);
  });

  it('does not issue a challenge to a role that cannot delete frozen evaluations', async () => {
    user = { id: 1, role_slug: RoleSlug.MONITOR };

    await del(frozenUrl()).expect(403);

    expect(await challengeKeys()).toEqual([]);
    expect(service.deleteFrozenEvaluation).not.toHaveBeenCalled();
  });

  it('does not issue a challenge to an administrator who does not manage the website', async () => {
    fga.check.mockResolvedValue(false);

    await del(frozenUrl()).expect(403);

    expect(await challengeKeys()).toEqual([]);
    expect(service.deleteFrozenEvaluation).not.toHaveBeenCalled();
  });

  it('does not ask for a challenge to delete an evaluation that is not frozen', async () => {
    await del('/evaluations/website/1/page/2/evaluation/3').expect(200);

    expect(service.deleteEvaluation).toHaveBeenCalledWith(1, 2, 3, expect.anything());
    expect(await challengeKeys()).toEqual([]);
  });

  it('no longer has a route with the key in the path', async () => {
    await del(`${frozenUrl()}/any-key`).expect(404);

    expect(service.deleteFrozenEvaluation).not.toHaveBeenCalled();
    expect(await challengeKeys()).toEqual([]);
  });
});
