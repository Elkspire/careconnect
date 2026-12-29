import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import { Audit } from '../../common/decorators/audit.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequireStaffPermission } from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { AuditLogInterceptor } from '../../common/interceptors/audit-log.interceptor';
import { CallTranscriptsService } from './call-transcripts.service';
import {
  AskTranscriptDto,
  TranscriptConsentDto,
  TranscriptLinesDto,
} from './video.dto';

/** The doctor's side of a call's transcript: asking, starting, giving up asking. */
@Controller('video')
export class CallTranscriptsController {
  constructor(private readonly transcripts: CallTranscriptsService) {}

  @Post('appointments/:appointmentId/transcripts')
  ask(
    @CurrentUser() user: AuthenticatedUser,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Body() body: AskTranscriptDto,
  ) {
    return this.transcripts.ask(user.id, appointmentId, body);
  }

  @Post('transcripts/:transcriptId/start')
  @HttpCode(200)
  start(
    @CurrentUser() user: AuthenticatedUser,
    @Param('transcriptId', ParseUUIDPipe) transcriptId: string,
  ) {
    return this.transcripts.start(user.id, transcriptId);
  }

  @Post('transcripts/:transcriptId/cancel')
  @HttpCode(200)
  cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('transcriptId', ParseUUIDPipe) transcriptId: string,
  ) {
    return this.transcripts.cancel(user.id, transcriptId);
  }
}

/**
 * Everyone in the call, by their call token (a caregiver has no sign-in):
 * answering, stopping, and sending what they said.
 */
@Controller('video/call/transcripts')
@Public()
export class CallTranscriptTokenController {
  constructor(private readonly transcripts: CallTranscriptsService) {}

  @Post(':transcriptId/consent')
  @HttpCode(200)
  consent(
    @Headers('authorization') authorization: string | undefined,
    @Param('transcriptId', ParseUUIDPipe) transcriptId: string,
    @Body() body: TranscriptConsentDto,
  ) {
    return this.transcripts.consent(authorization, transcriptId, body);
  }

  @Post(':transcriptId/stop')
  @HttpCode(200)
  stop(
    @Headers('authorization') authorization: string | undefined,
    @Param('transcriptId', ParseUUIDPipe) transcriptId: string,
  ) {
    return this.transcripts.stop(authorization, transcriptId);
  }

  @Post(':transcriptId/lines')
  @HttpCode(200)
  lines(
    @Headers('authorization') authorization: string | undefined,
    @Param('transcriptId', ParseUUIDPipe) transcriptId: string,
    @Body() body: TranscriptLinesDto,
  ) {
    return this.transcripts.addLines(authorization, transcriptId, body);
  }
}

/** A visit's call transcripts, for the clinic. */
@Controller('clinics/:clinicId/appointments/:appointmentId/transcripts')
@UseInterceptors(AuditLogInterceptor)
export class ClinicCallTranscriptsController {
  constructor(private readonly transcripts: CallTranscriptsService) {}

  @Get()
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'call_transcript')
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.transcripts.list(user.id, clinicId, appointmentId);
  }
}
