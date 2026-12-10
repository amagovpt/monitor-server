import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateTeamDTO {
  @IsNotEmpty({ message: 'Team name is required.' })
  @IsString({ message: 'Team name must be a string.' })
  @MinLength(3, { message: 'Team name must be at least 3 characters long.' })
  @MaxLength(100, { message: 'Team name cannot exceed 100 characters.' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  teamName: string;
}
