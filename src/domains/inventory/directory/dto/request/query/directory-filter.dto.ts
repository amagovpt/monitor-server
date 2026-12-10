import { Transform } from 'class-transformer';
import { IsOptional, IsNumber, IsBoolean, IsString } from 'class-validator';
import { BaseFilterDTO } from 'src/common/dto/request/base-filter.dto';
import { Directory } from '../../../directory.entity';

export class DirectoryFilterDTO
  extends BaseFilterDTO<Directory>
  implements Pick<Directory, 'id' | 'name' | 'isInObservatory'>
{
  @IsNumber()
  @IsOptional()
  id: number;

  @IsString()
  @IsOptional()
  name: string;

  @IsBoolean()
  @IsOptional()
  // Reads the raw value: the implicit conversion would turn the string "false" into true
  @Transform(({ obj, key }) => ({ true: true, false: false })[String(obj[key])] ?? obj[key])
  isInObservatory: boolean;

  @IsString()
  @IsOptional()
  searchTerm: string;
}
