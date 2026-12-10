import { IsInt, IsArray, ArrayMinSize, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';

/** Largest value of a Postgres integer, which is what the ids are */
const MAX_ID = 2147483647;

export class DeletePagesDto {
  @IsArray({ message: 'pageIds must be an array of numbers' })
  @ArrayMinSize(1, { message: 'pageIds must contain at least one number' })
  @IsInt({ each: true, message: 'pageIds must be an array of integers' })
  @Min(1, { each: true, message: 'Each page ID must be a positive number' })
  @Max(MAX_ID, { each: true, message: 'Each page ID is too large' })
  @Type(() => Number)
  pageIds: number[];
}
