import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppLoggerService } from 'src/core/app-logger/app-logger.service';
import { FgaService } from 'src/core/authorization/fga.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { NIC, NOME_COMPLETO } from './constants/constants';
import { AutenticacaoGovGuard } from './guards/autenticacao-gov.guard';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

/** HTTP layer only: how the controller gets the token and the user, and what it returns. */
describe('AuthController', () => {
  let app: NestExpressApplication;
  const auth = {
    logout: jest.fn(),
    loginLocal: jest.fn(),
    updateUserLastLogin: jest.fn(),
    generateAuthToken: jest.fn(),
  };

  const GOV = {
    AUTH_SERVER: 'https://gov',
    REDIRECT_URI: 'http://localhost:3000/login?a=1&b=2#x',
    CLIENT_ID: 'my client',
  };

  async function buildApp(config: Record<string, string>): Promise<NestExpressApplication> {
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: FgaService, useValue: { check: jest.fn() } },
        {
          provide: AppLoggerService,
          useValue: { setContext: jest.fn(), log: jest.fn(), error: jest.fn(), warn: jest.fn() },
        },
        { provide: ConfigService, useValue: new ConfigService(config) },
      ],
    })
      // Authentication itself is tested elsewhere: here the request is let through
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest().user = { id: 7 };
          return true;
        },
      })
      .overrideGuard(AutenticacaoGovGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest().user = { id: 5 };
          return true;
        },
      })
      .compile();
    const nest = moduleRef.createNestApplication<NestExpressApplication>();
    await nest.init();
    return nest;
  }

  beforeAll(async () => {
    app = await buildApp(GOV);
  });

  afterAll(() => app?.close());

  beforeEach(() => {
    jest.clearAllMocks();
    auth.logout.mockResolvedValue(undefined);
    auth.updateUserLastLogin.mockResolvedValue(undefined);
    auth.generateAuthToken.mockReturnValue('local.jwt');
  });

  describe('POST /auth/logout', () => {
    const logout = () => request(app.getHttpServer()).post('/auth/logout');

    it('invalidates the token of the request, without the scheme', async () => {
      await logout().set('Authorization', 'Bearer the.raw.token').expect(200, {});

      expect(auth.logout).toHaveBeenCalledWith('the.raw.token');
    });

    it('answers 401, and invalidates nothing, without an Authorization header', async () => {
      await logout().expect(401);

      expect(auth.logout).not.toHaveBeenCalled();
    });

    it.each(['Bearer', 'Bearer ', 'Basic dXNlcjpwYXNz', 'the.raw.token'])(
      'answers 401, and invalidates nothing, for the header "%s"',
      async (header) => {
        await logout().set('Authorization', header).expect(401);

        expect(auth.logout).not.toHaveBeenCalled();
      },
    );
  });

  describe('GET /auth/loginRedirect', () => {
    it('issues a local token for the user the Gov token belongs to', async () => {
      await request(app.getHttpServer())
        .get('/auth/loginRedirect?access_token=gov-token')
        .expect(200, { token: 'local.jwt' });

      expect(auth.generateAuthToken).toHaveBeenCalledWith({ id: 5 });
      expect(auth.updateUserLastLogin).toHaveBeenCalledWith(5);
    });
  });

  describe('GET /auth/login', () => {
    it('redirects to the Gov with the settings, encoded', async () => {
      const response = await request(app.getHttpServer()).get('/auth/login').expect(302);

      const location = new URL(response.headers.location);
      expect(location.origin + location.pathname).toBe('https://gov/oauth/askauthorization');
      // What would break the query if it were not encoded: & ? # and spaces
      expect(location.searchParams.get('redirect_uri')).toBe(GOV.REDIRECT_URI);
      expect(location.searchParams.get('client_id')).toBe(GOV.CLIENT_ID);
      expect(location.searchParams.get('response_type')).toBe('token');
      expect(location.searchParams.get('scope')).toBe(`${NIC} ${NOME_COMPLETO}`);
      expect([...location.searchParams.keys()]).toEqual([
        'redirect_uri',
        'client_id',
        'response_type',
        'scope',
      ]);
    });

    it.each(['AUTH_SERVER', 'REDIRECT_URI', 'CLIENT_ID'])(
      'fails, and does not redirect, when %s is not configured',
      async (missing) => {
        const config: Record<string, string> = { ...GOV };
        delete config[missing];
        const incomplete = await buildApp(config);

        const response = await request(incomplete.getHttpServer()).get('/auth/login');

        expect(response.status).toBe(500);
        expect(response.headers.location).toBeUndefined();
        await incomplete.close();
      },
    );
  });
});
