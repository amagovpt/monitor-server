import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { User } from 'src/domains/identity/user/user.entity';

/**
 * The user that `AutenticacaoGovGuard` found for the Gov access token. Not a session user:
 * there is no token yet, and it is the whole `User`, not the `AuthenticatedUser`.
 */
export const GovUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): User => ctx.switchToHttp().getRequest().user,
);
