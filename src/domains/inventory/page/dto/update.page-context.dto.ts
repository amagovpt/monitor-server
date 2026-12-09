import { ArrayMinSize, IsArray, IsEnum, IsInt, IsNotEmpty, Max, Min } from 'class-validator';
import { ContextEnum } from '../../context/context.enum';

/** Largest value of a Postgres integer, which is what the ids are */
const MAX_ID = 2147483647;

export class UpdatePageContextDto {
  @IsNotEmpty({ message: 'Page IDs are required' })
  @IsArray({ message: 'Page IDs must be an array of numbers' })
  @IsInt({ each: true, message: 'Each page ID must be an integer' })
  @Min(1, { each: true, message: 'Each page ID must be a positive number' })
  @Max(MAX_ID, { each: true, message: 'Each page ID is too large' })
  pageIds: number[];

  @IsArray({ message: 'Page contexts must be an array' })
  @ArrayMinSize(1, { message: 'At least one context is required: a page cannot be left without' })
  @IsEnum(ContextEnum, {
    each: true,
    message:
      'Each context must be a valid ContextEnum value: should be one of: ' +
      Object.values(ContextEnum).join(', '),
  })
  contexts: ContextEnum[];
}
