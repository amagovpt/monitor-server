import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsIn, IsInt, Min } from 'class-validator';

import { EvaluationTriggerType } from '../../dto/request/evaluation-trigger.dto';

/** Every trigger type but GLOBAL, which is what cancelling the whole queue does. */
const CANCELLABLE = [
  EvaluationTriggerType.DIRECTORY,
  EvaluationTriggerType.INSTITUTION,
  EvaluationTriggerType.TAGS,
  EvaluationTriggerType.WEBSITE,
  EvaluationTriggerType.PAGE,
] as const;

export class EvaluationCancelTargetsDTO {
  /** What the ids are of */
  @IsIn(CANCELLABLE, { message: `triggerType must be one of: ${CANCELLABLE.join(', ')}` })
  triggerType!: (typeof CANCELLABLE)[number];

  /** Ids of the targets of that type */
  @IsArray({ message: 'targetIds must be an array of numbers' })
  @ArrayMinSize(1, { message: 'targetIds must contain at least one target id' })
  @Type(() => Number)
  @IsInt({ each: true, message: 'Each targetId must be an integer' })
  @Min(1, { each: true, message: 'Each targetId must be at least 1' })
  targetIds!: number[];
}

export class CancelTargetsResponseDTO {
  /** Website jobs removed */
  websites!: number;

  /** Page jobs removed */
  pages!: number;

  /** Jobs already started, left to finish */
  running!: number;
}
