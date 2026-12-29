import {
  askRecordingSchema,
  askTranscriptSchema,
  callSessionSchema,
  finishRecordingSchema,
  guestCallSessionSchema,
  inviteCallGuestSchema,
  recordingConsentSchema,
  recordingUploadSchema,
  transcriptConsentSchema,
  transcriptLinesSchema,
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
export class AskTranscriptDto extends createZodDto(askTranscriptSchema) {}
export class TranscriptConsentDto extends createZodDto(
  transcriptConsentSchema,
) {}
export class TranscriptLinesDto extends createZodDto(transcriptLinesSchema) {}
