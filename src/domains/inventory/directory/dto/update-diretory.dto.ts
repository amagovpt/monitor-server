import { IsBoolean, IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { TagMatchingStrategyType } from '../directory.entity';

export class UpdateDirectory {
  @IsOptional()
  @IsEnum(['UNION', 'INTERSECTION'], {
    message: "strategy must be either 'UNION' or 'INTERSECTION'",
  })
  strategy: TagMatchingStrategyType;

  @IsOptional()
  @IsBoolean({ message: 'observatory must be a boolean' })
  isInObservatory: boolean;

  @IsString({ message: 'name must be a string' })
  @IsOptional()
  @MaxLength(255, { message: 'name must have at most 255 characters' })
  name: string;
}
