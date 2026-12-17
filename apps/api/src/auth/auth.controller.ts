import { Body, Controller, Get, Post, HttpCode, UseGuards } from "@nestjs/common";
import { AuthService } from "./auth.service";
import { JwtAuthGuard } from "../common/jwt-auth.guard";
import { CurrentUser } from "../common/current-user.decorator";
import type { AuthContext } from "../common/current-user";
import {
  RegisterDto, LoginDto, RefreshDto,
  VerifyEmailDto, ForgotPasswordDto, ResetPasswordDto, TwoFactorCodeDto,
} from "./dto";

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("register")
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Post("login")
  @HttpCode(200)
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  @Post("refresh")
  @HttpCode(200)
  refresh(@Body() dto: RefreshDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @Post("logout")
  @HttpCode(204)
  async logout(@Body() dto: RefreshDto): Promise<void> {
    await this.auth.logout(dto.refreshToken);
  }

  /** The signed-in user's own account status (for the security page). */
  @Get("me")
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: AuthContext) {
    return this.auth.me(user.userId);
  }

  /* ----- email verification ----- */

  @Post("verify-email")
  @HttpCode(200)
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.auth.verifyEmail(dto.token);
  }

  @Post("resend-verification")
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  resend(@CurrentUser() user: AuthContext) {
    return this.auth.resendVerification(user.userId);
  }

  /* ----- password reset ----- */

  @Post("forgot-password")
  @HttpCode(200)
  forgot(@Body() dto: ForgotPasswordDto) {
    return this.auth.forgotPassword(dto.email);
  }

  @Post("reset-password")
  @HttpCode(200)
  reset(@Body() dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto.token, dto.password);
  }

  /* ----- two-factor (TOTP) ----- */

  @Post("2fa/setup")
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  setup2fa(@CurrentUser() user: AuthContext) {
    return this.auth.startTwoFactor(user.userId);
  }

  @Post("2fa/enable")
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  enable2fa(@CurrentUser() user: AuthContext, @Body() dto: TwoFactorCodeDto) {
    return this.auth.enableTwoFactor(user.userId, dto.code);
  }

  @Post("2fa/disable")
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  disable2fa(@CurrentUser() user: AuthContext, @Body() dto: TwoFactorCodeDto) {
    return this.auth.disableTwoFactor(user.userId, dto.code);
  }

  @Post("2fa/backup-codes")
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  regenerateBackupCodes(@CurrentUser() user: AuthContext, @Body() dto: TwoFactorCodeDto) {
    return this.auth.regenerateBackupCodes(user.userId, dto.code);
  }
}
