import { Module } from '@nestjs/common';
import { MedicalSummaryModule } from '../medical-summary/medical-summary.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { VaultModule } from '../vault/vault.module';
import { ClinicController } from './clinic.controller';
import { ClinicService } from './clinic.service';
import { SecuritySettingsService } from './security-settings.service';
import { PatientCareService } from './patient-care.service';
import { PatientMergeService } from './patient-merge.service';
import { QuietHoursService } from './quiet-hours.service';
import { ScheduleBlocksService } from './schedule-blocks.service';

@Module({
  imports: [VaultModule, MedicalSummaryModule, NotificationsModule],
  controllers: [ClinicController],
  providers: [
    ClinicService,
    SecuritySettingsService,
    PatientCareService,
    PatientMergeService,
    QuietHoursService,
    ScheduleBlocksService,
  ],
  exports: [SecuritySettingsService],
})
export class ClinicModule {}
