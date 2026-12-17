import { IsEmail, IsOptional, IsString, MaxLength, MinLength } from "class-validator";

export class RegisterDto {
  @IsString() @MinLength(2) @MaxLength(100)
  name!: string;

  @IsEmail()
  email!: string;

  @IsString() @MinLength(8) @MaxLength(200)
  password!: string;
}

export class LoginDto {
  @IsEmail()
  email!: string;

  @IsString() @MinLength(1) @MaxLength(200)
  password!: string;

  /** Required only when the account has two-factor auth enabled. A 6-digit TOTP
   * code or a one-time backup code. */
  @IsOptional() @IsString() @MaxLength(20)
  totp?: string;
}

export class RefreshDto {
  @IsString()
  refreshToken!: string;
}

export class VerifyEmailDto {
  @IsString() @MinLength(10) @MaxLength(200)
  token!: string;
}

export class ForgotPasswordDto {
  @IsEmail()
  email!: string;
}

export class ResetPasswordDto {
  @IsString() @MinLength(10) @MaxLength(200)
  token!: string;

  @IsString() @MinLength(8) @MaxLength(200)
  password!: string;
}

export class TwoFactorCodeDto {
  @IsString() @MinLength(6) @MaxLength(20)
  code!: string;
}
