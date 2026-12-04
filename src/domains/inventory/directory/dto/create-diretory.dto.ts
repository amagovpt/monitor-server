import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { TagMatchingStrategyType } from '../directory.entity';

export class CreateDirectory {
  @IsNotEmpty({ message: 'name is required' })
  @IsString({ message: 'name must be a string' })
  @MaxLength(255, { message: 'name must have at most 255 characters' })
  name: string;

  @IsNotEmpty({ message: 'strategy is required' })
  @IsEnum(['UNION', 'INTERSECTION'], {
    message: "strategy must be either 'UNION' or 'INTERSECTION'",
  })
  strategy: TagMatchingStrategyType;

  @IsNotEmpty({ message: 'observatory is required' })
  @IsBoolean({ message: 'observatory must be a boolean' })
  isInObservatory: boolean;
}
