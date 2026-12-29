import {
  emailRecipientQuerySchema,
  scheduledEmailSchema,
} from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';

export class ScheduledEmailDto extends createZodDto(scheduledEmailSchema) {}
export class EmailRecipientQueryDto extends createZodDto(
  emailRecipientQuerySchema,
) {}
