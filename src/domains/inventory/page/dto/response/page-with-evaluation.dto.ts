import { Expose, Type } from 'class-transformer';

/** The most recent evaluation of a page */
export class PageEvaluationDTO {
  @Expose()
  id!: number;

  @Expose()
  score!: number;

  @Expose()
  @Type(() => Date)
  createdAt!: Date;

  @Expose()
  A!: number;

  @Expose()
  AA!: number;

  @Expose()
  AAA!: number;

  @Expose()
  tagCount!: number;
}

/** A page of the list, with its most recent evaluation, or null when it was never evaluated */
export class PageWithEvaluationDTO {
  @Expose()
  id!: number;

  @Expose()
  url!: string;

  @Expose()
  websiteId!: number;

  @Expose()
  createdAt!: Date;

  @Expose()
  updatedAt!: Date;

  @Expose()
  isInObservatory!: boolean;

  @Expose()
  createdById!: number | null;

  @Expose()
  updatedById!: number | null;

  @Expose()
  deletedAt!: Date | null;

  @Expose()
  deletedById!: number | null;

  @Expose()
  archivedAt!: Date | null;

  @Expose()
  @Type(() => PageEvaluationDTO)
  evaluation!: PageEvaluationDTO | null;
}
