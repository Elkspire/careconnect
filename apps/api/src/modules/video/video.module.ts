import { Module } from '@nestjs/common';
import { ClinicModule } from '../clinic/clinic.module';
import { ClinicalModule } from '../clinical/clinical.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CallRecordingsService } from './call-recordings.service';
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
  ],
  providers: [VideoService, CallRecordingsService, videoProviderFactory],
})
export class VideoModule {}
