import { validateCronExpression } from 'cron';
import Joi from 'joi';

/** 02:00 of 14 March, June, September and December. */
export const DEFAULT_QUARTERLY_EVALUATION_CRON = '0 2 14 3,6,9,12 *';

const flag = Joi.boolean().empty('').default(false);

const cronExpression = Joi.string()
  .empty('')
  .default(DEFAULT_QUARTERLY_EVALUATION_CRON)
  .custom((value: string, helpers) =>
    validateCronExpression(value).valid ? value : helpers.error('any.invalid'),
  );

/** The scheduled tasks of the quarterly cycle. Both are off unless enabled. */
export const quarterlyConfigSchema = {
  QUARTERLY_EVALUATION_ENABLED: flag,
  QUARTERLY_EVALUATION_CRON: cronExpression,
  QUARTERLY_CLOSURE_ENABLED: flag,
};
