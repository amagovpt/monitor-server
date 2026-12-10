import { Expose } from 'class-transformer';

/** A website, as the writes give it back */
export class WebsiteDTO {
  @Expose()
  id!: number;

  @Expose()
  title!: string;

  @Expose()
  baseUrl!: string;

  @Expose()
  institutionId!: number | null;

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

  /** Always null: only websites that were not deleted are written */
  @Expose()
  deletedAt!: Date | null;

  /** Always null: only websites that were not deleted are written */
  @Expose()
  deletedById!: number | null;
}
