import { Expose } from 'class-transformer';

export class ContextDTO {
  @Expose()
  id: number;

  /** Short code of the context, for example AMS or MONITOR */
  @Expose()
  code: string;

  @Expose()
  name: string | null;

  @Expose()
  description: string | null;
}
