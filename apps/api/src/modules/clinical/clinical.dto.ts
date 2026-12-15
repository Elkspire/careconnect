import {
  createClinicalNoteSchema,
  noteTemplateSchema,
  savePrescriptionSchema,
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
