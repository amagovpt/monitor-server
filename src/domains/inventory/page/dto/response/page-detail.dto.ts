import { Expose } from 'class-transformer';

/** A single page, with the score of its most recent evaluation */
export class PageDetailDTO {
  @Expose()
  id!: number;

  @Expose()
  url!: string;

  @Expose()
  websiteId!: number;

  @Expose()
  isInObservatory!: boolean;

  @Expose()
  createdAt!: Date;

  @Expose()
  updatedAt!: Date;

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

  /** Score of the most recent evaluation of the page, or null when it was never evaluated */
  @Expose()
  score!: number | null;
}
