import { Module } from '@nestjs/common';
import { ClinicModule } from '../clinic/clinic.module';
import { ClinicalModule } from '../clinical/clinical.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { chatCryptoFactory } from '../chat/chat-crypto';
import { CallRecordingsService } from './call-recordings.service';
import {
  CallTranscriptsController,
  CallTranscriptTokenController,
  ClinicCallTranscriptsController,
} from './call-transcripts.controller';
import { CallTranscriptsService } from './call-transcripts.service';
import { transcriptTranslatorFactory } from './transcript-translation';
import {
  CallTokenController,
  ClinicCallRecordingsController,
  SandboxVideoController,
  VideoController,
} from './video.controller';
import { videoProviderFactory } from './video-provider';
import { VideoService } from './video.service';

@Module({
  imports: [ClinicModule, ClinicalModule, NotificationsModule],
  controllers: [
    VideoController,
    CallTokenController,
    SandboxVideoController,
    ClinicCallRecordingsController,
    CallTranscriptsController,
    CallTranscriptTokenController,
    ClinicCallTranscriptsController,
  ],
  providers: [
    VideoService,
    CallRecordingsService,
    CallTranscriptsService,
    videoProviderFactory,
    // Transcript lines are sealed with the chat keys (CHAT_ENCRYPTION_KEYS).
    chatCryptoFactory,
    transcriptTranslatorFactory,
  ],
})
export class VideoModule {}
