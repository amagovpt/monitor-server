import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import Redis from 'ioredis';

import { FgaService } from 'src/core/authorization/fga.service';
import { AMS_ROLE_MANAGER } from 'src/core/authorization/policies/role.policies';
import { REDIS_CLIENT } from 'src/redis/types';

export const TICKET_SECONDS = 30;
export const SESSION_SECONDS = 15 * 60;
export const SESSION_COOKIE = 'bull_board_session';

const ticketKey = (ticket: string) => `bull-board:ticket:${ticket}`;
const sessionKey = (session: string) => `bull-board:session:${session}`;
const newToken = () => randomBytes(32).toString('base64url');

/**
 * Access to the Bull Board, for AMS managers. A browser does not send the Bearer token when
 * it opens a page, so an authenticated request gets a single-use ticket, which the board
 * exchanges for a short-lived cookie.
 */
@Injectable()
export class BoardAccessService {
  private readonly logger = new Logger(BoardAccessService.name);

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly fga: FgaService,
  ) {}

  /** Only call it for a user already checked to be an AMS manager. */
  async createTicket(userId: number): Promise<string> {
    const ticket = newToken();
    await this.redis.set(ticketKey(ticket), userId, 'EX', TICKET_SECONDS);
    return ticket;
  }

  /** Goes in front of every request to the board, which Nest guards do not cover. */
  middleware(basePath: string) {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const url = new URL(req.originalUrl, 'http://board');
        if (url.pathname === `${basePath}/enter`) {
          await this.enter(url.searchParams.get('ticket'), basePath, res);
          return;
        }

        const userId = await this.userOfSession(req.headers.cookie);
        if (!userId) {
          res.status(401).send('Open the queue dashboard again from the application.');
          return;
        }
        // On every request: removing the permission takes effect at once
        if (!(await this.isManager(userId))) {
          res.status(403).send('Only AMS managers can use the queue dashboard.');
          return;
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          this.logger.log(`User ${userId}: ${req.method} ${url.pathname}`);
        }
        next();
      } catch (error) {
        next(error);
      }
    };
  }

  private async enter(ticket: string | null, basePath: string, res: Response): Promise<void> {
    const userId = ticket ? await this.consume(ticketKey(ticket)) : null;
    if (!userId) {
      res.status(401).send('This link has expired or was already used.');
      return;
    }

    const session = newToken();
    await this.redis.set(sessionKey(session), userId, 'EX', SESSION_SECONDS);
    res.cookie(SESSION_COOKIE, session, {
      httpOnly: true,
      secure: process.env.NODE_ENV !== 'development',
      // Not sent with requests that other sites make to change something
      sameSite: 'lax',
      path: basePath,
      maxAge: SESSION_SECONDS * 1000,
    });
    res.redirect(302, basePath);
  }

  /** Reads and deletes in one step, so that it only works once. */
  private async consume(key: string): Promise<string | null> {
    const results = await this.redis.multi().get(key).del(key).exec();
    return (results?.[0]?.[1] as string | null) ?? null;
  }

  private async userOfSession(cookies = ''): Promise<string | null> {
    const session = cookies
      .split(';')
      .map((cookie) => cookie.trim().split('='))
      .find(([name]) => name === SESSION_COOKIE)?.[1];
    return session ? this.redis.get(sessionKey(session)) : null;
  }

  private isManager(userId: string): Promise<boolean> {
    return this.fga.check(
      `user:${userId}`,
      AMS_ROLE_MANAGER.action,
      `${AMS_ROLE_MANAGER.objectType}:${AMS_ROLE_MANAGER.resourceIdResolver()}`,
    );
  }
}
