import { Request } from 'express';

import { extractBearerToken } from './bearer-token.decorator';

const requestWith = (authorization?: string) =>
  ({ headers: authorization === undefined ? {} : { authorization } }) as Request;

describe('extractBearerToken', () => {
  it('gives the token without the scheme', () => {
    expect(extractBearerToken(requestWith('Bearer the.raw.token'))).toBe('the.raw.token');
  });

  it('accepts the scheme in any case', () => {
    expect(extractBearerToken(requestWith('bearer the.raw.token'))).toBe('the.raw.token');
  });

  it.each([
    ['no Authorization header', undefined],
    ['an empty header', ''],
    ['a scheme without token', 'Bearer'],
    ['a scheme and a space only', 'Bearer '],
    ['another scheme', 'Basic dXNlcjpwYXNz'],
    ['a token without scheme', 'the.raw.token'],
  ])('gives null for %s', (_name, header) => {
    expect(extractBearerToken(requestWith(header))).toBeNull();
  });
});
