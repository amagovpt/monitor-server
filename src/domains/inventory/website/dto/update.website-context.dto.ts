import { ArrayMinSize, IsArray, IsEnum } from 'class-validator';
import { ContextEnum } from '../../context/context.enum';

export class UpdateWebsiteContextDto {
  @IsArray({ message: 'Website contexts must be an array' })
  @ArrayMinSize(1, {
    message: 'At least one context is required: a website cannot be left without',
  })
  @IsEnum(ContextEnum, {
    each: true,
    message:
      'Each context must be a valid ContextEnum value: should be one of: ' +
      Object.values(ContextEnum).join(', '),
  })
  contexts: ContextEnum[];
}
