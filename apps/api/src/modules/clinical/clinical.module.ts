import { Module } from '@nestjs/common';
import { MedicalSummaryModule } from '../medical-summary/medical-summary.module';
import { ClinicalController } from './clinical.controller';
import { ClinicalService } from './clinical.service';
import { CurrentMedicinesService } from './current-medicines.service';
import { Icd10Controller } from './icd10.controller';
import { NoteTemplatesController } from './note-templates.controller';
import { NoteTemplatesService } from './note-templates.service';
import { PatientClinicalController } from './patient-clinical.controller';

@Module({
  imports: [MedicalSummaryModule],
  controllers: [
    ClinicalController,
    Icd10Controller,
    NoteTemplatesController,
    PatientClinicalController,
  ],
  providers: [ClinicalService, CurrentMedicinesService, NoteTemplatesService],
  exports: [ClinicalService],
})
export class ClinicalModule {}
