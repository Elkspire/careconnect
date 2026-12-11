import {
  addMedicationSchema,
  medicationDoseSchema,
  stopMedicationSchema,
} from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';

export class AddMedicationDto extends createZodDto(addMedicationSchema) {}
export class StopMedicationDto extends createZodDto(stopMedicationSchema) {}
export class MedicationDoseDto extends createZodDto(medicationDoseSchema) {}
