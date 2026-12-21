import { Module } from '@nestjs/common';
import { ClinicalModule } from '../clinical/clinical.module';
import { LabReportsModule } from '../labs/lab-reports.module';
import { MedicalSummaryModule } from '../medical-summary/medical-summary.module';
import { MedicationsModule } from '../medications/medications.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { VaultModule } from '../vault/vault.module';
import { AlertRulesController } from './alert-rules.controller';
import { AlertRulesModule } from './alert-rules.module';
import { ClinicController } from './clinic.controller';
import { ClinicService } from './clinic.service';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { ClinicLabReportsController } from './lab-reports.controller';
import { SecuritySettingsService } from './security-settings.service';
import { PatientCareService } from './patient-care.service';
import { PatientMergeService } from './patient-merge.service';
import { QuietHoursService } from './quiet-hours.service';
import { ScheduleBlocksService } from './schedule-blocks.service';
import { DoctorStatusService } from './doctor-status.service';
import { SavedSearchesController } from './saved-searches.controller';
import { SavedSearchesService } from './saved-searches.service';
import { TasksController } from './tasks.controller';
import { TasksService } from './tasks.service';
import { WaitingRoomController } from './waiting-room.controller';
import { WaitingRoomService } from './waiting-room.service';

import { BillingModule } from '../billing/billing.module';

@Module({
  imports: [
    AlertRulesModule,
    VaultModule,
    MedicalSummaryModule,
    NotificationsModule,
    ClinicalModule,
    MedicationsModule,
    LabReportsModule,
    BillingModule,
  ],
  controllers: [
    AlertRulesController,
    ClinicController,
    ClinicLabReportsController,
    DashboardController,
    SavedSearchesController,
    TasksController,
    WaitingRoomController,
  ],
  providers: [
    ClinicService,
    DashboardService,
    SecuritySettingsService,
    PatientCareService,
    PatientMergeService,
    QuietHoursService,
    ScheduleBlocksService,
    DoctorStatusService,
    SavedSearchesService,
    TasksService,
    WaitingRoomService,
  ],
  exports: [SecuritySettingsService],
})
export class ClinicModule {}
