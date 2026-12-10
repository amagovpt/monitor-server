import { UserPermission } from '../interfaces/types';

export class LoginResponseDTO {
  /** JWT of the session */
  token!: string;

  /** Environment of the server, for example DEV or PRD */
  amsEnv!: string;

  /** What the user can do with the users of their role */
  authorizationLevel!: UserPermission;
}
