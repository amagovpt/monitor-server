import { Global, INestApplication, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { BullBoardModule } from '@bull-board/nestjs';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import request from 'supertest';
import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

import { FgaService } from 'src/core/authorization/fga.service';
import { REDIS_CLIENT } from 'src/redis/types';
import { QUEUE_NAMES } from '../queues.config';
import { BoardAccessService, SESSION_COOKIE } from './board-access.service';
import { boardQueue, boardRootOptions } from './board.module';

const fga = { check: jest.fn() };

@Global()
@Module({ providers: [{ provide: FgaService, useValue: fga }], exports: [FgaService] })
class FakeFgaModule {}

const BOARD = '/admin/queues';
const queues = [QUEUE_NAMES.EVAL_PRIVATE, QUEUE_NAMES.CRAWL_PUBLIC];

/** The real board, as the application wires it, over a real Redis. OpenFGA is mocked. */
describe('Bull Board access', () => {
  let container: StartedTestContainer;
  let app: INestApplication;
  let access: BoardAccessService;

  const http = () => request(app.getHttpServer());
  const queue = (name: string) => app.get<Queue>(getQueueToken(name), { strict: false });

  beforeAll(async () => {
    container = await new GenericContainer('redis:7-alpine')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
      .start();
    const connection = { host: container.getHost(), port: container.getMappedPort(6379) };
    process.env.REDIS_HOST = connection.host;
    process.env.REDIS_PORT = String(connection.port);

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        FakeFgaModule,
        BullModule.forRoot({ connection }),
        BullModule.registerQueue(...queues.map((name) => ({ name }))),
        BullBoardModule.forRootAsync(boardRootOptions),
        BullBoardModule.forFeature(...queues.map(boardQueue)),
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    access = app.get(BoardAccessService, { strict: false });
  }, 120_000);

  afterAll(async () => {
    await app?.get<Redis>(REDIS_CLIENT, { strict: false }).quit();
    await app?.close();
    await container?.stop();
  });

  beforeEach(() => fga.check.mockReset().mockResolvedValue(true));

  /** Follows the link as the browser would, and returns the cookie it receives. */
  async function enter(userId = 7): Promise<string> {
    const ticket = await access.createTicket(userId);
    const res = await http().get(`${BOARD}/enter?ticket=${ticket}`).expect(302);
    expect(res.headers.location).toBe(BOARD);
    return res.headers['set-cookie'][0];
  }

  it.each([
    BOARD,
    `${BOARD}/`,
    `${BOARD}/api/queues`,
    `${BOARD}/queue/x`,
    '/ADMIN/queues/api/queues',
  ])('is closed without a session: %s', async (path) => {
    await http().get(path).expect(401);
    await http().get(path).set('Cookie', `${SESSION_COOKIE}=made-up`).expect(401);
  });

  it('opens with the link, which only works once', async () => {
    const ticket = await access.createTicket(7);
    const cookie = (await http().get(`${BOARD}/enter?ticket=${ticket}`).expect(302)).headers[
      'set-cookie'
    ][0];
    await http().get(`${BOARD}/enter?ticket=${ticket}`).expect(401);
    await http().get(`${BOARD}/enter?ticket=made-up`).expect(401);

    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toContain(`Path=${BOARD}`);
    await http().get(BOARD).set('Cookie', cookie).expect(200);
    await http().get(`${BOARD}/api/queues`).set('Cookie', cookie).expect(200);
  });

  it('closes as soon as the user is no longer an AMS manager', async () => {
    const cookie = await enter(7);
    fga.check.mockResolvedValue(false);

    await http().get(`${BOARD}/api/queues`).set('Cookie', cookie).expect(403);

    expect(fga.check).toHaveBeenCalledWith('user:7', 'can_manage_users', 'role:ams');
  });

  it('only lets an evaluation queue be looked at', async () => {
    const cookie = await enter();
    const remove = async (name: string) => {
      const { id } = await queue(name).add('job', {});
      const res = await http().put(`${BOARD}/api/queues/${name}/${id}/clean`).set('Cookie', cookie);
      return { status: res.status, kept: !!(await queue(name).getJob(id!)) };
    };

    expect(await remove(QUEUE_NAMES.EVAL_PRIVATE)).toEqual({ status: 405, kept: true });
    expect(await remove(QUEUE_NAMES.CRAWL_PUBLIC)).toEqual({ status: 204, kept: false });
  });
});
