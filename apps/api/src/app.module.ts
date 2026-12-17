import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { APP_GUARD } from "@nestjs/core";
import { HealthModule } from "./health/health.module";
import { PrismaModule } from "./prisma/prisma.module";
import { QueueModule } from "./queue/queue.module";
import { AuthModule } from "./auth/auth.module";
import { WorkspacesModule } from "./workspaces/workspaces.module";
import { BillingModule } from "./billing/billing.module";
import { SocialModule } from "./social/social.module";
import { MediaModule } from "./media/media.module";
import { AdsModule } from "./ads/ads.module";
import { PublishingModule } from "./publishing/publishing.module";
import { EngagementModule } from "./engagement/engagement.module";
import { ReconciliationModule } from "./reconciliation/reconciliation.module";
import { CalendarModule } from "./calendar/calendar.module";
import { MailModule } from "./mail/mail.service";
import { AnalyticsModule } from "./analytics/analytics.module";
import { MembersModule } from "./members/members.module";
import { AdminModule } from "./admin/admin.module";
import { SettingsModule } from "./settings/settings.service";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    PrismaModule,
    QueueModule,
    MailModule,
    SettingsModule,
    HealthModule,
    AuthModule,
    WorkspacesModule,
    BillingModule,
    SocialModule,
    MediaModule,
    AdsModule,
    PublishingModule,
    EngagementModule,
    ReconciliationModule,
    CalendarModule,
    AnalyticsModule,
    MembersModule,
    AdminModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
