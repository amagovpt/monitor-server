import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';

import { StampLevel } from '../enums/stamp-level.enum';

export class StampResponseDTO {
  @Expose()
  @ApiProperty()
  id: number;

  @Expose()
  @ApiProperty()
  websiteId: number;

  @Expose()
  @ApiProperty({ enum: StampLevel })
  stamp: StampLevel;

  /** When the stamp was awarded, as given by who registered it. */
  @Expose()
  @ApiProperty()
  stampDate: Date;

  @Expose()
  @ApiProperty()
  createdAt: Date;

  @Expose()
  @ApiProperty()
  updatedAt: Date;
}
