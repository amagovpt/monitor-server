/**
 * Marks the rows as deleted with a newer version of them.
 * The flag has no alias on purpose: `1 AS is_deleted` would hide the column in the filter.
 */
export const EVALUATION_DELETE_QUERY = `
INSERT INTO accessibility.evaluations_temp (
    evaluation_id,
    directories_ids,
    institution_id,
    website_id,
    page_id,
    evaluation_date,
    score,
    rule_id,
    count,
    is_deleted
)
SELECT
    evaluation_id,
    directories_ids,
    institution_id,
    website_id,
    page_id,
    evaluation_date,
    score,
    rule_id,
    count,
    1
FROM accessibility.evaluations_temp FINAL
WHERE evaluation_id = {evaluationId:UInt32} AND is_deleted = 0 AND is_migrated = 0`;

export const EVALUATION_DELETE_ROLLBACK_QUERY = `
DELETE FROM accessibility.evaluations_temp
WHERE evaluation_id = {evaluationId:UInt32}`;

const PAGE = 'website_id = {websiteId:UInt32} AND page_id = {pageId:UInt32}';

/**
 * A frozen evaluation is removed for good, to correct a mistake. Its rows are in the final
 * tables, and the one before it becomes the latest of the page again.
 * Run in this order. All of them can be repeated.
 */
export const FROZEN_EVALUATION_DELETE_QUERIES = [
  'DELETE FROM accessibility.evaluations WHERE evaluation_id = {evaluationId:UInt32}',
  'DELETE FROM accessibility.evaluations_temp WHERE evaluation_id = {evaluationId:UInt32}',
  `DELETE FROM accessibility.latest_page_evaluations
   WHERE ${PAGE} AND evaluation_id = {evaluationId:UInt32}`,
  // Same columns as mv_latest_page_evaluations, which only reacts to inserts
  `INSERT INTO accessibility.latest_page_evaluations (
    website_id, page_id, evaluation_id, evaluation_date, score,
    aaa_error_count, aa_error_count, a_error_count, total_error_count,
    failed_rules, warning_rules, passed_rules, version, is_deleted
  )
  SELECT
    website_id,
    page_id,
    evaluation_id,
    evaluation_date,
    score,
    countIf(dictGet('rules_dict', 'wcag_level', rule_id) = 'AAA' AND rule_result = 'failed'),
    countIf(dictGet('rules_dict', 'wcag_level', rule_id) = 'AA' AND rule_result = 'failed'),
    countIf(dictGet('rules_dict', 'wcag_level', rule_id) = 'A' AND rule_result = 'failed'),
    sumIf(count, rule_result = 'failed'),
    CAST(sumMap(
      if(rule_result = 'failed', [rule_id], CAST([], 'Array(LowCardinality(String))')),
      if(rule_result = 'failed', [count], CAST([], 'Array(UInt32)'))
    ), 'Map(LowCardinality(String), UInt32)'),
    CAST(sumMap(
      if(rule_result = 'warning', [rule_id], CAST([], 'Array(LowCardinality(String))')),
      if(rule_result = 'warning', [count], CAST([], 'Array(UInt32)'))
    ), 'Map(LowCardinality(String), UInt32)'),
    CAST(sumMap(
      if(rule_result = 'passed', [rule_id], CAST([], 'Array(LowCardinality(String))')),
      if(rule_result = 'passed', [count], CAST([], 'Array(UInt32)'))
    ), 'Map(LowCardinality(String), UInt32)'),
    toUInt64(toUnixTimestamp64Milli(toDateTime64(evaluation_date, 3))),
    0
  FROM accessibility.evaluations
  WHERE ${PAGE} AND evaluation_id IN (
    SELECT evaluation_id FROM accessibility.evaluations
    WHERE ${PAGE}
    ORDER BY evaluation_date DESC, evaluation_id DESC
    LIMIT 1
  )
  GROUP BY website_id, page_id, evaluation_id, evaluation_date, score`,
];
