import {
  askRecordingSchema,
  callSessionSchema,
  finishRecordingSchema,
  guestCallSessionSchema,
  inviteCallGuestSchema,
  recordingConsentSchema,
  recordingUploadSchema,
  videoSignalSchema,
  videoSignalsQuerySchema,
} from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';

export class CallSessionDto extends createZodDto(callSessionSchema) {}
export class VideoSignalDto extends createZodDto(videoSignalSchema) {}
export class VideoSignalsQueryDto extends createZodDto(
  videoSignalsQuerySchema,
) {}
export class InviteCallGuestDto extends createZodDto(inviteCallGuestSchema) {}
export class GuestCallSessionDto extends createZodDto(guestCallSessionSchema) {}
export class AskRecordingDto extends createZodDto(askRecordingSchema) {}
export class RecordingConsentDto extends createZodDto(recordingConsentSchema) {}
export class RecordingUploadDto extends createZodDto(recordingUploadSchema) {}
export class FinishRecordingDto extends createZodDto(finishRecordingSchema) {}
