import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import {
  hashPassword,
  verifyPassword,
  signJwt,
  randomToken,
  encryptSecret,
  decryptSecret,
  generateTotpSecret,
  verifyTotp,
  otpauthUrl,
} from "@socialflow/shared";
import { createHash } from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";
import { MailService } from "../mail/mail.service";
import { loadConfig } from "../config/configuration";
import type { RegisterDto, LoginDto } from "./dto";

const ACCESS_TTL = 15 * 60; // 15 minutes
const REFRESH_TTL_DAYS = 30;
const EMAIL_VERIFY_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000; // 1h

interface TokenPair {
  accessToken: string;
  refreshToken: string;
  user: { id: string; name: string; email: string };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  private sha(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  /** Mint a single-use verification token, storing only its hash. */
  private async createVerificationToken(
    userId: string,
    purpose: "EMAIL_VERIFY" | "PASSWORD_RESET",
    ttlMs: number,
  ): Promise<string> {
    const token = randomToken(32);
    await this.prisma.verificationToken.create({
      data: {
        userId,
        purpose,
        tokenHash: this.sha(token),
        expiresAt: new Date(Date.now() + ttlMs),
      },
    });
    return token;
  }

  private async issue(user: {
    id: string;
    name: string;
    email: string;
  }): Promise<TokenPair> {
    const cfg = loadConfig();
    const accessToken = signJwt(
      { sub: user.id, email: user.email },
      cfg.jwtAccessSecret,
      ACCESS_TTL,
    );
    const refreshToken = randomToken(48);
    const expiresAt = new Date(
      Date.now() + REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000,
    );
    await this.prisma.session.create({
      data: { userId: user.id, tokenHash: this.sha(refreshToken), expiresAt },
    });
    return { accessToken, refreshToken, user };
  }

  async register(dto: RegisterDto): Promise<TokenPair> {
    const email = dto.email.toLowerCase().trim();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw new ConflictException("Email already registered");
    const user = await this.prisma.user.create({
      data: {
        name: dto.name.trim(),
        email,
        passwordHash: hashPassword(dto.password),
        status: "ACTIVE",
      },
      select: { id: true, name: true, email: true },
    });
    // Fire off an email-verification token (non-blocking for sign-up).
    const token = await this.createVerificationToken(user.id, "EMAIL_VERIFY", EMAIL_VERIFY_TTL_MS);
    await this.mail.sendEmailVerification(user.email, token);
    return this.issue(user);
  }

  async login(dto: LoginDto): Promise<TokenPair> {
    const email = dto.email.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user?.passwordHash || !verifyPassword(dto.password, user.passwordHash)) {
      throw new UnauthorizedException("Invalid email or password");
    }
    if (user.status === "SUSPENDED" || user.status === "DELETED") {
      throw new UnauthorizedException("Account is not active");
    }
    // Two-factor gate: if enabled, a valid TOTP code OR a one-time backup code.
    if (user.twoFactorEnabledAt && user.twoFactorSecret) {
      if (!dto.totp) {
        throw new UnauthorizedException("Two-factor code required");
      }
      const secret = decryptSecret(user.twoFactorSecret);
      const okTotp = verifyTotp(secret, dto.totp);
      const okBackup = okTotp ? false : await this.consumeBackupCode(user, dto.totp);
      if (!okTotp && !okBackup) {
        throw new UnauthorizedException("Invalid two-factor code");
      }
    }
    return this.issue({ id: user.id, name: user.name, email: user.email });
  }

  /* -------------------- email verification -------------------- */

  async verifyEmail(token: string): Promise<{ verified: true }> {
    const record = await this.prisma.verificationToken.findUnique({
      where: { tokenHash: this.sha(token) },
    });
    if (!record || record.purpose !== "EMAIL_VERIFY" || record.usedAt || record.expiresAt < new Date()) {
      throw new BadRequestException("This verification link is invalid or has expired.");
    }
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: record.userId }, data: { emailVerifiedAt: new Date() } }),
      this.prisma.verificationToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
    ]);
    return { verified: true };
  }

  async resendVerification(userId: string): Promise<{ sent: true }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BadRequestException("User not found");
    if (user.emailVerifiedAt) return { sent: true }; // already verified; no-op
    const token = await this.createVerificationToken(user.id, "EMAIL_VERIFY", EMAIL_VERIFY_TTL_MS);
    await this.mail.sendEmailVerification(user.email, token);
    return { sent: true };
  }

  /* -------------------- password reset -------------------- */

  async forgotPassword(email: string): Promise<{ ok: true }> {
    const normalized = email.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({ where: { email: normalized } });
    // Always return ok — never reveal whether an email is registered.
    if (user && user.status !== "DELETED") {
      const token = await this.createVerificationToken(user.id, "PASSWORD_RESET", PASSWORD_RESET_TTL_MS);
      await this.mail.sendPasswordReset(user.email, token);
    }
    return { ok: true };
  }

  async resetPassword(token: string, newPassword: string): Promise<{ reset: true }> {
    const record = await this.prisma.verificationToken.findUnique({
      where: { tokenHash: this.sha(token) },
    });
    if (!record || record.purpose !== "PASSWORD_RESET" || record.usedAt || record.expiresAt < new Date()) {
      throw new BadRequestException("This reset link is invalid or has expired.");
    }
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: record.userId }, data: { passwordHash: hashPassword(newPassword) } }),
      this.prisma.verificationToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
      // Revoke all active sessions so a stolen session can't outlive a reset.
      this.prisma.session.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    return { reset: true };
  }

  /* -------------------- two-factor (TOTP) -------------------- */

  async startTwoFactor(userId: string): Promise<{ secret: string; otpauthUrl: string }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BadRequestException("User not found");
    if (user.twoFactorEnabledAt) throw new BadRequestException("Two-factor is already enabled.");
    const secret = generateTotpSecret();
    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorSecret: encryptSecret(secret), twoFactorEnabledAt: null },
    });
    return {
      secret,
      otpauthUrl: otpauthUrl({ secret, account: user.email, issuer: "adstools" }),
    };
  }

  /** Generate N recovery codes; returns the plaintext (shown once) and hashes. */
  private generateBackupCodes(n = 10): { plain: string[]; hashes: string[] } {
    const plain = Array.from({ length: n }, () => {
      const raw = randomToken(5).replace(/[^a-z0-9]/gi, "").slice(0, 10).toLowerCase();
      return `${raw.slice(0, 5)}-${raw.slice(5, 10)}`;
    });
    return { plain, hashes: plain.map((c) => this.sha(c)) };
  }

  /** Consume a one-time backup code if it matches; removes it on success. */
  private async consumeBackupCode(user: { id: string; twoFactorBackupCodes?: string[] }, code: string): Promise<boolean> {
    const hashes = user.twoFactorBackupCodes ?? [];
    const h = this.sha((code ?? "").trim().toLowerCase());
    const idx = hashes.indexOf(h);
    if (idx === -1) return false;
    const remaining = hashes.filter((_, i) => i !== idx);
    await this.prisma.user.update({ where: { id: user.id }, data: { twoFactorBackupCodes: remaining } });
    return true;
  }

  async enableTwoFactor(userId: string, code: string): Promise<{ enabled: true; backupCodes: string[] }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.twoFactorSecret) throw new BadRequestException("Start two-factor setup first.");
    if (user.twoFactorEnabledAt) return { enabled: true, backupCodes: [] };
    const secret = decryptSecret(user.twoFactorSecret);
    if (!verifyTotp(secret, code)) throw new BadRequestException("That code is incorrect. Try again.");
    const codes = this.generateBackupCodes();
    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorEnabledAt: new Date(), twoFactorBackupCodes: codes.hashes },
    });
    return { enabled: true, backupCodes: codes.plain };
  }

  /** Re-issue backup codes (invalidates the old set); requires a current code. */
  async regenerateBackupCodes(userId: string, code: string): Promise<{ backupCodes: string[] }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.twoFactorSecret || !user.twoFactorEnabledAt) throw new BadRequestException("Two-factor is not enabled.");
    const secret = decryptSecret(user.twoFactorSecret);
    const ok = verifyTotp(secret, code) || (await this.consumeBackupCode(user, code));
    if (!ok) throw new BadRequestException("That code is incorrect.");
    const codes = this.generateBackupCodes();
    await this.prisma.user.update({ where: { id: userId }, data: { twoFactorBackupCodes: codes.hashes } });
    return { backupCodes: codes.plain };
  }

  async disableTwoFactor(userId: string, code: string): Promise<{ disabled: true }> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.twoFactorSecret || !user.twoFactorEnabledAt) {
      throw new BadRequestException("Two-factor is not enabled.");
    }
    const secret = decryptSecret(user.twoFactorSecret);
    if (!verifyTotp(secret, code)) throw new BadRequestException("That code is incorrect.");
    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorSecret: null, twoFactorEnabledAt: null, twoFactorBackupCodes: [] },
    });
    return { disabled: true };
  }

  async refresh(refreshToken: string): Promise<TokenPair> {
    const tokenHash = this.sha(refreshToken);
    const session = await this.prisma.session.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt < new Date()
    ) {
      throw new UnauthorizedException("Invalid or expired refresh token");
    }
    // Rotate: revoke the used session and issue a fresh pair.
    await this.prisma.session.update({
      where: { id: session.id },
      data: { revokedAt: new Date() },
    });
    return this.issue({
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
    });
  }

  async me(userId: string) {
    const u = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!u) throw new UnauthorizedException("Account not found");
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      emailVerified: !!u.emailVerifiedAt,
      twoFactorEnabled: !!u.twoFactorEnabledAt,
      backupCodesLeft: (u.twoFactorBackupCodes ?? []).length,
    };
  }

  async logout(refreshToken: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { tokenHash: this.sha(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
