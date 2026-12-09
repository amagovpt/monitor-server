import { applyDecorators } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { LocalLoginDto } from './dto/local-login.dto';
import { LoginResponseDTO } from './dto/login-response.dto';
import { TokenResponseDTO } from './dto/token-response.dto';

export const AuthDocs = {
  controller: () => applyDecorators(ApiTags('auth')),

  login: () =>
    applyDecorators(
      ApiOperation({ summary: 'Login via username/password' }),
      ApiBody({
        type: LocalLoginDto,
        description: 'User credentials for authentication',
      }),
      ApiResponse({
        status: 200,
        description: 'The session token and what the user can do',
        type: LoginResponseDTO,
      }),
      ApiResponse({ status: 400, description: 'Username or password missing' }),
      ApiResponse({ status: 401, description: 'Invalid credentials' }),
    ),

  logout: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Invalidate the current session token',
        description: 'The token stops working at once. Safe to repeat.',
      }),
      ApiBearerAuth(),
      ApiResponse({ status: 200, description: 'The token was invalidated. No body' }),
      ApiResponse({ status: 401, description: 'Missing or invalid token' }),
    ),

  loginGov: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Start Oauth2 flow with Autenticação.Gov',
        description: 'Redirects the user to the government identity provider',
      }),
      ApiResponse({
        status: 302,
        description: 'Redirecting to Autenticação.Gov portal',
      }),
    ),

  verifyToken: () =>
    applyDecorators(
      ApiOperation({
        summary: 'Verify AGov Token and Issue Local JWT',
        description:
          'Callback endpoint after government authentication. The Gov access token comes in the query string.',
      }),
      ApiQuery({
        name: 'access_token',
        required: true,
        description: 'Access token given by Autenticação.Gov',
      }),
      ApiResponse({
        status: 200,
        description: 'Local session established',
        type: TokenResponseDTO,
      }),
      ApiResponse({ status: 403, description: 'No user with that citizen card' }),
    ),
};
