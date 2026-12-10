import { ExecutionContext } from '@nestjs/common';

/** The website of the request: the `:websiteId` of the path. */
const websiteIdFromRoute = (ctx: ExecutionContext): string | undefined =>
  ctx.switchToHttp().getRequest().params.websiteId;

/** Who can see the website. */
export const WEBSITE_VIEWER = {
  objectType: 'website',
  action: 'can_view',
  resourceIdResolver: websiteIdFromRoute,
} as const;

/** Who can edit the website. `can_edit` includes whoever can manage it. */
export const WEBSITE_EDITOR = {
  objectType: 'website',
  action: 'can_edit',
  resourceIdResolver: websiteIdFromRoute,
} as const;

/** Who can manage the website. */
export const WEBSITE_MANAGER = {
  objectType: 'website',
  action: 'can_manage',
  resourceIdResolver: websiteIdFromRoute,
} as const;
