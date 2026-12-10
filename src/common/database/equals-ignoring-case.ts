import { FindOperator, Raw } from 'typeorm';

/** `where` condition that matches the whole text regardless of case. Unlike ILIKE, no wildcards. */
export function equalsIgnoringCase(value: string): FindOperator<string> {
  return Raw((column) => `LOWER(${column}) = LOWER(:ignoringCase)`, { ignoringCase: value });
}
