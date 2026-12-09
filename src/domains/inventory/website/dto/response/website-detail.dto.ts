import { OmitType } from '@nestjs/swagger';
import { Expose, Type } from 'class-transformer';
import { WebsiteWithScoreDTO } from './website-with-score.dto';

export class WebsiteInstitutionDTO {
  @Expose()
  id!: number;

  @Expose()
  shortName!: string;

  @Expose()
  longName!: string;

  @Expose()
  createdAt!: Date;

  @Expose()
  updatedAt!: Date;

  @Expose()
  createdById!: number | null;

  @Expose()
  updatedById!: number | null;
}

/**
 * The website of the detail: what the list gives, but with its institution instead of the id of
 * it. The institution is always there: the object, or null when the website has none.
 */
export class WebsiteDetailDTO extends OmitType(WebsiteWithScoreDTO, ['institutionId'] as const) {
  @Expose()
  @Type(() => WebsiteInstitutionDTO)
  institution!: WebsiteInstitutionDTO | null;
}
