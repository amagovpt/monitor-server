import {  IsNotEmpty, IsString, MaxLength } from "class-validator";

export class CreateInstitutionDto {
  @IsNotEmpty({message: "shortName is required"})
  @IsString({message: "shortName must be a string"})
  @MaxLength(100, {message: "shortName must have at most 100 characters"})
  shortName: string;
  @IsString({message: "longName must be a string"})
  @IsNotEmpty({message: "longName is required"})
  @MaxLength(255, {message: "longName must have at most 255 characters"})
  longName: string;
}
