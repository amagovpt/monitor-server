-- Team names and usernames are unique regardless of case. The text is stored as typed.
-- TypeORM can't declare indexes on expressions, so they are created here and by the migration.
CREATE UNIQUE INDEX IF NOT EXISTS uq_teams_short_name_lower
    ON teams (LOWER(short_name));
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_username_lower
    ON users (LOWER(username));
