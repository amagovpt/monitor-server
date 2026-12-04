import { Expose } from 'class-transformer';
import { UserDTO } from './user.dto';

/** A single user, with what is needed to edit it. */
export class UserDetailDTO extends UserDTO {
  @Expose()
  ccNumber: string;
}
