import {
  Controller,
  UnauthorizedException,
  Post,
  UseGuards,
  Get,
  Res,
  UseInterceptors,
  HttpCode,
  Body,
} from '@nestjs/common';
import { TrackMetric } from 'src/core/telemetry/decorators/trace.decorator';
import { AuthService } from './auth.service';
import { Response } from 'express';
import { AutenticacaoGovGuard } from './guards/autenticacao-gov.guard';
import { LoggingInterceptor } from 'src/core/log/log.interceptor';

import { AuthDocs } from './auth.swagger';
import { LocalLoginDto } from './dto/local-login.dto';
import { LoginResponseDTO } from './dto/login-response.dto';
import { ConfigService } from '@nestjs/config/dist/config.service';
import { Protected } from 'src/core/authorization/decorators/protected.decorator';
import { Public } from 'src/core/authorization/decorators/public.decorator';
import { NIC, NOME_COMPLETO } from './constants/constants';
import { BearerToken } from './decorators/bearer-token.decorator';
import { GovUser } from './decorators/gov-user.decorator';
import { TokenResponseDTO } from './dto/token-response.dto';
import { User } from 'src/domains/identity/user/user.entity';

@AuthDocs.controller()
@Controller('auth')
@UseInterceptors(LoggingInterceptor)
export class AuthController {
  constructor(
    private readonly configService: ConfigService,
    private readonly authService: AuthService,
  ) {}

  @AuthDocs.login()
  @Public({ reason: 'Local credential login must be reachable without a token' })
  @Post('login')
  @HttpCode(200)
  @TrackMetric('login')
  async login(@Body() userLoginDto: LocalLoginDto): Promise<LoginResponseDTO> {
    const result = await this.authService.loginLocal(userLoginDto.username, userLoginDto.password);
    if (!result || !result.token) {
      throw new UnauthorizedException();
    }
    this.authService.updateUserLastLogin(result.id);

    return {
      token: result.token,
      amsEnv: result.amsEnv,
      authorizationLevel: result.authorizationLevel,
    };
  }

  @AuthDocs.logout()
  @Protected({ roles: 'authenticated' })
  @Post('logout')
  @HttpCode(200)
  async logout(@BearerToken() token: string): Promise<void> {
    await this.authService.logout(token);
  }

  @AuthDocs.loginGov()
  @Public({ reason: 'Starts the Autenticacao.gov redirect flow before any token exists' })
  @Get('login')
  async loginGov(@Res() response: Response): Promise<void> {
    // Missing settings fail here: a redirect to ".../undefined" would only fail at the Gov
    const authServer = this.configService.getOrThrow<string>('AUTH_SERVER');
    const redirectUri = encodeURIComponent(this.configService.getOrThrow<string>('REDIRECT_URI'));
    const clientId = encodeURIComponent(this.configService.getOrThrow<string>('CLIENT_ID'));

    response.redirect(
      `${authServer}/oauth/askauthorization?redirect_uri=${redirectUri}&client_id=${clientId}&response_type=token&scope=${NIC}%20${NOME_COMPLETO}`,
    );
  }

  @AuthDocs.verifyToken()
  @Public({ reason: 'Authenticated by AutenticacaoGovGuard via the gov access_token, not by JWT' })
  @UseGuards(AutenticacaoGovGuard)
  @Get('loginRedirect')
  async verifyToken(@GovUser() user: User): Promise<TokenResponseDTO> {
    const token = this.authService.generateAuthToken(user);

    await this.authService.updateUserLastLogin(user.id);

    return { token };
  }
}
