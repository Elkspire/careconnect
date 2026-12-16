import { Module } from '@nestjs/common';
import { MedicalSummaryModule } from '../medical-summary/medical-summary.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ClinicalController } from './clinical.controller';
import { ClinicalService } from './clinical.service';
import { CosignQueueService } from './cosign-queue.service';
import { CurrentMedicinesService } from './current-medicines.service';
import { Icd10Controller } from './icd10.controller';
import { NoteTemplatesController } from './note-templates.controller';
import { NoteTemplatesService } from './note-templates.service';
import { PatientClinicalController } from './patient-clinical.controller';
import {
  PatientVisitSummariesController,
  VisitSummariesController,
} from './visit-summaries.controller';
import { VisitSummariesService } from './visit-summaries.service';

@Module({
  imports: [MedicalSummaryModule, NotificationsModule],
  controllers: [
    ClinicalController,
    Icd10Controller,
    NoteTemplatesController,
    PatientClinicalController,
    PatientVisitSummariesController,
    VisitSummariesController,
  ],
  providers: [
    ClinicalService,
    CosignQueueService,
    CurrentMedicinesService,
    NoteTemplatesService,
    VisitSummariesService,
  ],
  exports: [ClinicalService],
})
export class ClinicalModule {}
