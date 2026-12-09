/**
 * Scalar subquery: the average of the latest evaluation score of each active
 * (not deleted, not archived) page of a website, rounded to one decimal.
 * Only the pages of the context, and their evaluations of that same context, count.
 * NULL when no page of the website has a scored evaluation.
 *
 * Needs the parameter `scoreContextId`: the context of who asks (AMS or Monitor).
 *
 * @param idColumn Reference to the id of the website in the outer query, e.g. `w.id`.
 *   It becomes part of the SQL text, so it must never come from a request.
 */
export const avgLastEvaluationScoreSql = (idColumn: string): string => `(
      SELECT ROUND(AVG(le.score), 1)
      FROM pages pg
      INNER JOIN page_contexts pc
        ON pc.page_id = pg.id AND pc.context_id = :scoreContextId
      INNER JOIN LATERAL (
        SELECT ev.score
        FROM evaluations ev
        INNER JOIN evaluation_contexts ec
          ON ec.evaluation_id = ev.id AND ec.context_id = :scoreContextId
        WHERE ev.page_id = pg.id
        ORDER BY ev.created_at DESC
        LIMIT 1
      ) le ON TRUE
      WHERE pg.website_id = ${idColumn}
        AND pg.deleted_at IS NULL
        AND pg.archived_at IS NULL
    )`;

/**
 * The score of every website, in a single pass. The same rule as `avgLastEvaluationScoreSql`,
 * for when the score of many websites is needed at once.
 *
 * Needs the parameter `scoreContextId`.
 */
export const websiteScoresSql = `
  SELECT pg.website_id, ROUND(AVG(l.score), 1) AS score
  FROM pages pg
  INNER JOIN page_contexts pc
    ON pc.page_id = pg.id AND pc.context_id = :scoreContextId
  INNER JOIN (
    SELECT DISTINCT ON (ev.page_id) ev.page_id, ev.score
    FROM evaluations ev
    INNER JOIN evaluation_contexts ec
      ON ec.evaluation_id = ev.id AND ec.context_id = :scoreContextId
    ORDER BY ev.page_id, ev.created_at DESC
  ) l ON l.page_id = pg.id
  WHERE pg.deleted_at IS NULL AND pg.archived_at IS NULL
  GROUP BY pg.website_id`;
