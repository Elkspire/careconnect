import {
  cosignPrescriptionSchema,
  createClinicalNoteSchema,
  noteTemplateSchema,
  openVisitSummarySchema,
  returnPrescriptionSchema,
  savePrescriptionSchema,
  sendVisitSummarySchema,
  signClinicalNoteSchema,
  updateClinicalNoteSchema,
} from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';

export class CreateClinicalNoteDto extends createZodDto(
  createClinicalNoteSchema,
) {}
export class UpdateClinicalNoteDto extends createZodDto(
  updateClinicalNoteSchema,
) {}
export class SavePrescriptionDto extends createZodDto(savePrescriptionSchema) {}
export class SignClinicalNoteDto extends createZodDto(signClinicalNoteSchema) {}
export class NoteTemplateDto extends createZodDto(noteTemplateSchema) {}
export class CosignPrescriptionDto extends createZodDto(
  cosignPrescriptionSchema,
) {}
export class ReturnPrescriptionDto extends createZodDto(
  returnPrescriptionSchema,
) {}
export class SendVisitSummaryDto extends createZodDto(sendVisitSummarySchema) {}
export class OpenVisitSummaryDto extends createZodDto(openVisitSummarySchema) {}
