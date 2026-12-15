import { Module } from '@nestjs/common';
import { MedicalSummaryModule } from '../medical-summary/medical-summary.module';
import { ClinicalController } from './clinical.controller';
import { ClinicalService } from './clinical.service';
import { NoteTemplatesController } from './note-templates.controller';
import { NoteTemplatesService } from './note-templates.service';
import { PatientClinicalController } from './patient-clinical.controller';

@Module({
  imports: [MedicalSummaryModule],
  controllers: [
    ClinicalController,
    NoteTemplatesController,
    PatientClinicalController,
  ],
  providers: [ClinicalService, NoteTemplatesService],
  exports: [ClinicalService],
})
export class ClinicalModule {}
