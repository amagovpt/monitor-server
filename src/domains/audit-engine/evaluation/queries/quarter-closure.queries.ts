/** Replaced by the list of evaluation ids. */
export const IDS = '__IDS__';

const COLUMNS = `
    evaluation_id,
    directories_ids,
    institution_id,
    website_id,
    page_id,
    evaluation_date,
    score,
    rule_id,
    count,
    rule_result`;

export const MIGRATE_EVALUATIONS_QUERY = `
INSERT INTO evaluations (${COLUMNS}
)
SELECT ${COLUMNS}
FROM evaluations_temp FINAL
WHERE evaluation_id IN (${IDS}) AND is_deleted = 0 AND is_migrated = 0
  -- Already copied by an earlier, interrupted, run
  AND evaluation_id NOT IN (SELECT evaluation_id FROM evaluations WHERE evaluation_id IN (${IDS}))`;

/** A newer version of each row, which replaces the one not yet migrated. */
export const MARK_AS_MIGRATED_QUERY = `
INSERT INTO evaluations_temp (${COLUMNS},
    is_migrated
)
SELECT ${COLUMNS},
    1
FROM evaluations_temp FINAL
WHERE evaluation_id IN (${IDS}) AND is_deleted = 0 AND is_migrated = 0`;
