import { ApiProperty } from '@nestjs/swagger';
import { Expose } from 'class-transformer';

import { AuditStatus } from 'src/common/enums/audit-status.enum';

export class DeclarationResponseDTO {
  @Expose()
  @ApiProperty()
  id: number;

  @Expose()
  @ApiProperty()
  websiteId: number;

  @Expose()
  @ApiProperty({ enum: AuditStatus })
  declaration: AuditStatus;

  /** When the declaration was awarded, as given by who registered it. */
  @Expose()
  @ApiProperty()
  declarationDate: Date;

  @Expose()
  @ApiProperty()
  createdAt: Date;

  @Expose()
  @ApiProperty()
  updatedAt: Date;
}
