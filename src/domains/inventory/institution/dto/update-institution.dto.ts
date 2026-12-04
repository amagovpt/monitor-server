import { IsOptional, IsString, MaxLength } from "class-validator";

export class UpdateInstitutionDto {

  @IsOptional()
  @IsString({message: "shortName must be a string"})
  @MaxLength(100, {message: "shortName must have at most 100 characters"})
  shortName: string;
  @IsOptional()
  @IsString({message: "longName must be a string"})
  @MaxLength(255, {message: "longName must have at most 255 characters"})
  longName: string;

}
