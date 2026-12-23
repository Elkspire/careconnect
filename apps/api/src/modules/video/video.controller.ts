import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { requestOrigin } from '../../common/util/request-origin';
import {
  CallSessionDto,
  VideoSignalDto,
  VideoSignalsQueryDto,
} from './video.dto';
import { VideoService } from './video.service';

/**
 * Joining a video or audio visit: the visit's doctor or patient gets the
 * provider's short-lived token for its room.
 */
@Controller('video')
export class VideoController {
  constructor(private readonly video: VideoService) {}

  @Post('appointments/:appointmentId/session')
  @HttpCode(200)
  session(
    @CurrentUser() user: AuthenticatedUser,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Body() body: CallSessionDto,
    @Req() req: Request,
  ) {
    return this.video.session(user.id, appointmentId, {
      renew: body.renew,
      ...requestOrigin(req),
    });
  }
}

/**
 * The video sandbox's signalling: passes the setup messages between a
 * visit's two browsers. Public to the sign-in check; the call token in the
 * Authorization header is the permission, and names the room. Gone unless
 * the sandbox is the provider.
 */
@Controller('video/sandbox/signals')
@Public()
export class SandboxVideoController {
  constructor(private readonly video: VideoService) {}

  @Post()
  send(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: VideoSignalDto,
  ) {
    return this.video.sendSignal(authorization, body);
  }

  @Get()
  list(
    @Headers('authorization') authorization: string | undefined,
    @Query() query: VideoSignalsQueryDto,
  ) {
    return this.video.signals(authorization, query.after);
  }
}
