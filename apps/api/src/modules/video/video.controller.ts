import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseInterceptors,
} from '@nestjs/common';
import type { Request } from 'express';
import { Audit } from '../../common/decorators/audit.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequireStaffPermission } from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { AuditLogInterceptor } from '../../common/interceptors/audit-log.interceptor';
import { requestOrigin } from '../../common/util/request-origin';
import { CallRecordingsService } from './call-recordings.service';
import {
  AskRecordingDto,
  CallSessionDto,
  FinishRecordingDto,
  GuestCallSessionDto,
  InviteCallGuestDto,
  RecordingConsentDto,
  RecordingUploadDto,
  VideoSignalDto,
  VideoSignalsQueryDto,
} from './video.dto';
import { VideoService } from './video.service';

/**
 * A video or audio visit's call, for its doctor and patient (signed in):
 * joining, caregivers, ending it, and the doctor's side of recording.
 */
@Controller('video')
export class VideoController {
  constructor(
    private readonly video: VideoService,
    private readonly recordings: CallRecordingsService,
  ) {}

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

  /** The call connected: it isn't a no-show. */
  @Post('appointments/:appointmentId/connected')
  @HttpCode(200)
  connected(
    @CurrentUser() user: AuthenticatedUser,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.video.connected(user.id, appointmentId);
  }

  /** The doctor ends the call for everyone. */
  @Post('appointments/:appointmentId/end')
  @HttpCode(200)
  end(
    @CurrentUser() user: AuthenticatedUser,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.video.end(user.id, appointmentId);
  }

  @Get('appointments/:appointmentId/guests')
  guests(
    @CurrentUser() user: AuthenticatedUser,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.video.guests(user.id, appointmentId);
  }

  /** Texts a caregiver a link into the call. */
  @Post('appointments/:appointmentId/guests')
  inviteGuest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Body() body: InviteCallGuestDto,
  ) {
    return this.video.inviteGuest(user.id, appointmentId, body);
  }

  @Delete('appointments/:appointmentId/guests/:guestId')
  removeGuest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Param('guestId', ParseUUIDPipe) guestId: string,
  ) {
    return this.video.removeGuest(user.id, appointmentId, guestId);
  }

  /** The doctor asks everyone else in the call to agree to a recording. */
  @Post('appointments/:appointmentId/recordings')
  askToRecord(
    @CurrentUser() user: AuthenticatedUser,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Body() body: AskRecordingDto,
  ) {
    return this.recordings.ask(user.id, appointmentId, body);
  }

  @Post('recordings/:recordingId/start')
  @HttpCode(200)
  startRecording(
    @CurrentUser() user: AuthenticatedUser,
    @Param('recordingId', ParseUUIDPipe) recordingId: string,
  ) {
    return this.recordings.start(user.id, recordingId);
  }

  @Post('recordings/:recordingId/cancel')
  @HttpCode(200)
  cancelRecording(
    @CurrentUser() user: AuthenticatedUser,
    @Param('recordingId', ParseUUIDPipe) recordingId: string,
  ) {
    return this.recordings.cancel(user.id, recordingId);
  }

  @Post('recordings/:recordingId/upload')
  @HttpCode(200)
  recordingUpload(
    @CurrentUser() user: AuthenticatedUser,
    @Param('recordingId', ParseUUIDPipe) recordingId: string,
    @Body() body: RecordingUploadDto,
  ) {
    return this.recordings.uploadUrl(user.id, recordingId, body);
  }

  @Post('recordings/:recordingId/finish')
  @HttpCode(200)
  finishRecording(
    @CurrentUser() user: AuthenticatedUser,
    @Param('recordingId', ParseUUIDPipe) recordingId: string,
    @Body() body: FinishRecordingDto,
  ) {
    return this.recordings.finish(user.id, recordingId, body);
  }
}

/**
 * The parts of a call that work without signing in. A caregiver's link is
 * the permission to join; after that, as for the sandbox's signalling, the
 * call token in the Authorization header is.
 */
@Controller('video')
@Public()
export class CallTokenController {
  constructor(
    private readonly video: VideoService,
    private readonly recordings: CallRecordingsService,
  ) {}

  /** A caregiver joining by the link they were emailed. */
  @Post('guests/session')
  @HttpCode(200)
  guestSession(@Body() body: GuestCallSessionDto, @Req() req: Request) {
    return this.video.guestSession(body, requestOrigin(req));
  }

  /** The patient's or a caregiver's answer to the doctor's request to record. */
  @Post('call/recordings/:recordingId/consent')
  @HttpCode(200)
  consent(
    @Headers('authorization') authorization: string | undefined,
    @Param('recordingId', ParseUUIDPipe) recordingId: string,
    @Body() body: RecordingConsentDto,
  ) {
    return this.recordings.consent(authorization, recordingId, body);
  }

  /** Someone who agreed stops the recording. */
  @Post('call/recordings/:recordingId/withdraw')
  @HttpCode(200)
  withdraw(
    @Headers('authorization') authorization: string | undefined,
    @Param('recordingId', ParseUUIDPipe) recordingId: string,
  ) {
    return this.recordings.withdraw(authorization, recordingId);
  }
}

/**
 * The video sandbox's signalling: passes the setup messages between the
 * browsers in a visit's call. Public to the sign-in check; the call token
 * in the Authorization header is the permission, and names the room. Gone
 * unless the sandbox is the provider.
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

/** A visit's call recordings, for the clinic: who agreed, and playing them. */
@Controller('clinics/:clinicId/appointments/:appointmentId/recordings')
@UseInterceptors(AuditLogInterceptor)
export class ClinicCallRecordingsController {
  constructor(private readonly recordings: CallRecordingsService) {}

  @Get()
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'call_recording')
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.recordings.list(user.id, clinicId, appointmentId);
  }

  @Get(':recordingId/url')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'call_recording')
  playUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Param('recordingId', ParseUUIDPipe) recordingId: string,
  ) {
    return this.recordings.playUrl(
      user.id,
      clinicId,
      appointmentId,
      recordingId,
    );
  }
}
