/**
 * Message of each unique violation, by table and column. The same column name exists in
 * several tables, so the column alone is not enough.
 */
export const UNIQUE_CONSTRAINT_MAPPINGS: Record<
  string,
  Record<string, { property: string; message: string }>
> = {
  institutions: {
    short_name: {
      property: 'shortName',
      message: 'Organization with this shortName already exists.',
    },
    long_name: { property: 'longName', message: 'Organization with this longName already exists.' },
  },
  websites: {
    base_url: { property: 'baseUrl', message: 'Website with this baseUrl already exists.' },
  },
  teams: {
    short_name: { property: 'teamName', message: 'A team with this name already exists.' },
  },
  users: {
    username: {
      property: 'username',
      message: 'A user with the provided username already exists.',
    },
    cc_number: {
      property: 'ccNumber',
      message: 'A user with the provided citizen card number already exists.',
    },
  },
};
