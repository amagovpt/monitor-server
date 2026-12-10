import { IsEnum } from 'class-validator';
import { ContextEnum } from '../context.enum';

export class ContextCodeParamDTO {
  /** Code of the context */
  @IsEnum(ContextEnum, {
    message: `code must be one of: ${Object.values(ContextEnum).join(', ')}`,
  })
  code!: ContextEnum;
}
