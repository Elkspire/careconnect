import {
  callSessionSchema,
  videoSignalSchema,
  videoSignalsQuerySchema,
} from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';

export class CallSessionDto extends createZodDto(callSessionSchema) {}
export class VideoSignalDto extends createZodDto(videoSignalSchema) {}
export class VideoSignalsQueryDto extends createZodDto(
  videoSignalsQuerySchema,
) {}
