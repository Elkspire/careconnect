import { saveLabReportSchema } from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';

export class SaveLabReportDto extends createZodDto(saveLabReportSchema) {}
