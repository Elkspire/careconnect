import {
  availabilityQuerySchema,
  cancelAppointmentSchema,
  createAppointmentSchema,
  declineAppointmentRequestSchema,
  joinWaitlistSchema,
  preVisitFormSchema,
  rescheduleAppointmentSchema,
  scheduleDayQuerySchema,
  staffCreateAppointmentSchema,
} from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';

export class AvailabilityQueryDto extends createZodDto(
  availabilityQuerySchema,
) {}
export class CreateAppointmentDto extends createZodDto(
  createAppointmentSchema,
) {}
export class RescheduleAppointmentDto extends createZodDto(
  rescheduleAppointmentSchema,
) {}
export class CancelAppointmentDto extends createZodDto(
  cancelAppointmentSchema,
) {}
export class PreVisitFormDto extends createZodDto(preVisitFormSchema) {}
export class JoinWaitlistDto extends createZodDto(joinWaitlistSchema) {}
export class StaffCreateAppointmentDto extends createZodDto(
  staffCreateAppointmentSchema,
) {}
export class ScheduleDayQueryDto extends createZodDto(scheduleDayQuerySchema) {}
export class DeclineAppointmentRequestDto extends createZodDto(
  declineAppointmentRequestSchema,
) {}
