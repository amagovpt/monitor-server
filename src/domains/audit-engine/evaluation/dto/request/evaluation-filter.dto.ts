import { BaseFilterDTO } from 'src/common/dto/request/base-filter.dto';
import { Evaluation } from '../../entities/evaluation.entity';
import { IsInt, IsNumberString, IsOptional, IsString } from 'class-validator';

export class EvaluationFilterDTO
  extends BaseFilterDTO<Evaluation>
  implements Required<Pick<Evaluation, 'pageTitle' | 'score' | 'A' | 'AA' | 'AAA' | 'tagCount'>>
{
  @IsOptional()
  @IsString()
  pageTitle: string;

  @IsOptional()
  @IsNumberString()
  score: string;

  @IsOptional()
  @IsInt()
  A: number;

  @IsOptional()
  @IsInt()
  AA: number;

  @IsOptional()
  @IsInt()
  AAA: number;

  @IsOptional()
  @IsInt()
  tagCount: number;
}
