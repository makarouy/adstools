import { Global, Injectable, Logger, Module, Optional } from "@nestjs/common";
import nodemailer, { type Transporter } from "nodemailer";
import { SettingsService } from "../settings/settings.service";

/**
 * Transactional email over SMTP (e.g. a mailbox from your hosting's cPanel, or
 * any provider's SMTP relay). Settings come from Admin → Integrations → Email
 * (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM), falling back to the
 * environment. Without SMTP_HOST it records and logs the message instead of
 * sending it — it never pretends a real email was delivered.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  /** Last message per recipient — useful in development and tests. */
  readonly outbox = new Map<string, { subject: string; body: string; at: number }>();
  private transport: { sig: string; t: Transporter } | null = null;

  constructor(@Optional() private readonly settings?: SettingsService) {}

  private async setting(key: string): Promise<string> {
    return this.settings ? this.settings.get(key) : process.env[key] ?? "";
  }

  private async smtp(): Promise<{ t: Transporter; from: string } | null> {
    const host = (await this.setting("SMTP_HOST")).trim();
    if (!host) return null;
    const port = Number((await this.setting("SMTP_PORT")) || 587);
    const user = (await this.setting("SMTP_USER")).trim();
    const pass = await this.setting("SMTP_PASS");
    const from = (await this.setting("MAIL_FROM")).trim() || (user ? `adstools <${user}>` : "adstools <no-reply@localhost>");
    const sig = JSON.stringify([host, port, user, pass]);
    if (this.transport?.sig !== sig) {
      this.transport = {
        sig,
        t: nodemailer.createTransport({
          host,
          port,
          secure: port === 465, // implicit TLS on 465; STARTTLS is negotiated on 587/25
          auth: user ? { user, pass } : undefined,
          connectionTimeout: 15_000,
          greetingTimeout: 15_000,
          socketTimeout: 30_000,
        }),
      };
    }
    return { t: this.transport.t, from };
  }

  /**
   * Send one message. Returns whether it went out. Never throws for the normal
   * flows (a mail outage must not block sign-up or password reset); use
   * `sendTest` to see the actual error.
   */
  private async deliver(to: string, subject: string, body: string): Promise<boolean> {
    this.outbox.set(to, { subject, body, at: Date.now() });
    let smtp: Awaited<ReturnType<MailService["smtp"]>> = null;
    try {
      smtp = await this.smtp();
    } catch (e) {
      this.logger.error(`[mail] settings unavailable: ${(e as Error).message}`);
    }
    if (!smtp) {
      this.logger.log(`[mail:not-sent] no SMTP configured; to=${to} subject="${subject}"`);
      return false;
    }
    try {
      await smtp.t.sendMail({ from: smtp.from, to, subject, text: body });
      this.logger.log(`[mail:sent] to=${to} subject="${subject}"`);
      return true;
    } catch (e) {
      this.logger.error(`[mail:failed] to=${to} subject="${subject}": ${(e as Error).message}`);
      return false;
    }
  }

  /** Admin "send test email": surfaces the real SMTP error to the operator. */
  async sendTest(to: string): Promise<{ sent: boolean; error?: string }> {
    const smtp = await this.smtp();
    if (!smtp) return { sent: false, error: "Email isn't set up yet — fill in SMTP host, port, user and password first." };
    try {
      await smtp.t.sendMail({
        from: smtp.from,
        to,
        subject: "adstools test email",
        text: "This is a test message from adstools. If you can read it, email sending works.",
      });
      return { sent: true };
    } catch (e) {
      return { sent: false, error: (e as Error).message };
    }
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

  /** Returns whether it went out: removal must not proceed without the link. */
  async sendSocialAccountRemoval(to: string, token: string, accountName: string): Promise<boolean> {
    const url = this.link(`/confirm-account-removal?token=${encodeURIComponent(token)}`);
    return this.deliver(
      to,
      `Confirm removing ${accountName} from adstools`,
      `Someone (hopefully you) asked to remove the connected account "${accountName}" from your adstools workspace.\n\n` +
        `Open this link to confirm: ${url}\n\nThe link expires in 1 hour. If you didn't ask for this, ignore this email — nothing changes.`,
    );
  }

  async sendWorkspaceInvite(to: string, token: string): Promise<void> {
    const url = this.link(`/invite?token=${encodeURIComponent(token)}`);
    await this.deliver(to, "You've been invited to an adstools workspace", `Join the workspace: ${url} (expires in 7 days)`);
  }
}

@Global()
@Module({ providers: [MailService], exports: [MailService] })
export class MailModule {}
