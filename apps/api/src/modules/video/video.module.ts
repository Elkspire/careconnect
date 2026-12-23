import { Module } from '@nestjs/common';
import { SandboxVideoController, VideoController } from './video.controller';
import { videoProviderFactory } from './video-provider';
import { VideoService } from './video.service';

@Module({
  controllers: [VideoController, SandboxVideoController],
  providers: [VideoService, videoProviderFactory],
})
export class VideoModule {}
