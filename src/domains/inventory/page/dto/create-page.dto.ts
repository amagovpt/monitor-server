import { IsArray, IsUrl, ArrayMinSize } from 'class-validator';
import { Transform } from 'class-transformer';

export class CreatePageDto {
  @IsArray({ message: 'pagesUrl must be an array of strings' })
  @ArrayMinSize(1, { message: 'pagesUrl must contain at least one URL' })
  @IsUrl({}, { each: true, message: 'Each URL in pagesUrl must be a valid URL' })
  @Transform(({ value }) => value?.map((url: string) => url.trim()))
  pagesUrl: string[];
}
