import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { DatabaseModule } from './common/database/database.module';
import { ClinicRoleGuard } from './common/guards/clinic-role.guard';
import { SupabaseAuthGuard } from './common/guards/supabase-auth.guard';
import { StorageModule } from './common/storage/storage.module';
import { SupabaseAdminModule } from './common/supabase/supabase-admin.module';
import { AdminModule } from './modules/admin/admin.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { BillingModule } from './modules/billing/billing.module';
import { BookingModule } from './modules/booking/booking.module';
import { ClinicModule } from './modules/clinic/clinic.module';
import { ClinicalModule } from './modules/clinical/clinical.module';
import { CronModule } from './modules/cron/cron.module';
import { DirectoryModule } from './modules/directory/directory.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { PatientsModule } from './modules/patients/patients.module';
import { PractitionersModule } from './modules/practitioners/practitioners.module';
import { ReviewsModule } from './modules/reviews/reviews.module';
import { SharesModule } from './modules/shares/shares.module';
import { VaultModule } from './modules/vault/vault.module';
import { VerificationModule } from './modules/verification/verification.module';
import { VideoModule } from './modules/video/video.module';
import { ScheduledEmailsModule } from './modules/scheduled-emails/scheduled-emails.module';
import { SoapDraftsModule } from './modules/soap-drafts/soap-drafts.module';
import { ChatModule } from './modules/chat/chat.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    EventEmitterModule.forRoot(),
    DatabaseModule,
    StorageModule,
    SupabaseAdminModule,
    AuditModule,
    AuthModule,
    DirectoryModule,
    ReviewsModule,
    PatientsModule,
    PractitionersModule,
    BookingModule,
    BillingModule,
    ClinicModule,
    ClinicalModule,
    VaultModule,
    VideoModule,
    ScheduledEmailsModule,
    SoapDraftsModule,
    ChatModule,
    SharesModule,
    VerificationModule,
    NotificationsModule,
    AdminModule,
    CronModule.register(),
  ],
  controllers: [AppController],
  providers: [
    AppService,
    // Order matters: SupabaseAuthGuard populates request.user before
    // ClinicRoleGuard needs it.
    { provide: APP_GUARD, useClass: SupabaseAuthGuard },
    { provide: APP_GUARD, useClass: ClinicRoleGuard },
  ],
})
export class AppModule {}
