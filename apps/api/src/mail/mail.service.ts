import { Global, Injectable, Logger, Module } from "@nestjs/common";

/**
 * Transactional email. This foundation ships WITHOUT a bound SMTP/provider
 * transport (none is available in the build sandbox), so by default it records
 * and logs the message instead of sending it — it never pretends a real email
 * was delivered. Wire a real transport in `deliver()` for production; the auth
 * flows call this and do not depend on how it is sent.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  /** Last message per recipient — useful in development and tests. */
  readonly outbox = new Map<string, { subject: string; body: string; at: number }>();

  private get from(): string {
    return process.env.MAIL_FROM ?? "SocialFlow <no-reply@socialflow.local>";
  }

  private async deliver(to: string, subject: string, body: string): Promise<void> {
    this.outbox.set(to, { subject, body, at: Date.now() });
    // No transport configured → log, do not claim delivery. Replace this with a
    // real provider (SMTP/SES/etc.) to actually send.
    this.logger.log(`[mail:not-sent] to=${to} from=${this.from} subject="${subject}"`);
  }

  private link(path: string): string {
    const base = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
    return `${base}${path}`;
  }

  async sendEmailVerification(to: string, token: string): Promise<void> {
    const url = this.link(`/verify-email?token=${encodeURIComponent(token)}`);
    await this.deliver(to, "Verify your adstools email", `Confirm your email: ${url}`);
  }

  async sendPasswordReset(to: string, token: string): Promise<void> {
    const url = this.link(`/reset-password?token=${encodeURIComponent(token)}`);
    await this.deliver(to, "Reset your adstools password", `Reset your password: ${url} (expires in 1 hour)`);
  }

  async sendWorkspaceInvite(to: string, token: string): Promise<void> {
    const url = this.link(`/invite?token=${encodeURIComponent(token)}`);
    await this.deliver(to, "You've been invited to an adstools workspace", `Join the workspace: ${url} (expires in 7 days)`);
  }
}

@Global()
@Module({ providers: [MailService], exports: [MailService] })
export class MailModule {}
