import { websiteScoresSql } from '../website/website-score.sql';

/**
 * The score of every directory, in a single query: the average of the scores of its websites.
 * Websites without a score are left out; a directory with none has no row.
 *
 * The websites of a directory follow the rule of the view `v_directory_websites`:
 * UNION takes the websites with at least one of the tags of the directory, INTERSECTION
 * only those with all of them. Removed websites are left out.
 *
 * Needs the parameter `scoreContextId`.
 */
export const directoryScoresSql = `
  WITH website_scores AS (${websiteScoresSql}),
  directory_tag_totals AS (
    SELECT directory_id, COUNT(DISTINCT tag_id) AS total_tags
    FROM directory_tags
    GROUP BY directory_id
  ),
  directory_websites AS (
    SELECT dt.directory_id, tw.website_id, s.score
    FROM directory_tags dt
    INNER JOIN directories d ON d.id = dt.directory_id
    INNER JOIN directory_tag_totals t ON t.directory_id = dt.directory_id
    INNER JOIN website_tags tw ON tw.tag_id = dt.tag_id
    INNER JOIN websites w ON w.id = tw.website_id AND w.deleted_at IS NULL
    INNER JOIN website_scores s ON s.website_id = tw.website_id
    GROUP BY dt.directory_id, tw.website_id, s.score, d.tag_matching_strategy, t.total_tags
    HAVING d.tag_matching_strategy = 'UNION' OR COUNT(DISTINCT tw.tag_id) = t.total_tags
  )
  SELECT directory_id, ROUND(AVG(score), 1) AS score
  FROM directory_websites
  GROUP BY directory_id`;
