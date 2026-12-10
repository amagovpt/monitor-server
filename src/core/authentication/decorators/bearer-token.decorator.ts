import { createParamDecorator, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Request } from 'express';
import { ExtractJwt } from 'passport-jwt';

/** The bearer token of the request, read the way the JWT strategy reads it. */
export const extractBearerToken = (request: Request): string | null =>
  ExtractJwt.fromAuthHeaderAsBearerToken()(request);

/** The token of the request, without the scheme. A request without one is refused. */
export const BearerToken = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
  const token = extractBearerToken(ctx.switchToHttp().getRequest<Request>());
  if (!token) throw new UnauthorizedException('No token provided');
  return token;
});
