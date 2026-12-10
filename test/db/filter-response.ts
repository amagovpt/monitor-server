import { ArgumentsHost } from '@nestjs/common';

import { DbConstraintExceptionFilter } from 'src/core/filters/db-unique-contraint.filter';

/** Runs the operation and returns what the global filter would answer to its database error. */
export async function dbErrorResponse(operation: Promise<unknown>): Promise<unknown> {
  const error = await operation.then(
    () => {
      throw new Error('Expected the operation to fail');
    },
    (e) => e,
  );
  let body: unknown;
  const response = {
    status: () => response,
    json: (value: unknown) => (body = value),
  };
  const host = { switchToHttp: () => ({ getResponse: () => response }) };
  new DbConstraintExceptionFilter().catch(error, host as unknown as ArgumentsHost);
  return body;
}
