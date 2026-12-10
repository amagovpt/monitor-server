import { Expose } from 'class-transformer';

export class TeamDTO {
  @Expose()
  id: number;
  @Expose()
  teamName: string;
  @Expose()
  createdAt: Date;
  @Expose()
  updatedAt: Date;
  @Expose()
  usersCount: number;

  @Expose()
  websitesCount: number;
}
