import {
  Body,
  Controller,
  Get,
  Header,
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
import { OpenVisitSummaryDto, SendVisitSummaryDto } from './clinical.dto';
import { VisitSummariesService } from './visit-summaries.service';

/** The doctor's side: sending a visit's summary to the patient. */
@Controller('clinics/:clinicId/clinical-notes/:appointmentId/summary')
@UseInterceptors(AuditLogInterceptor)
export class VisitSummariesController {
  constructor(private readonly summaries: VisitSummariesService) {}

  @Get()
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'visit_summary')
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
  ) {
    return this.summaries.get(user.id, clinicId, appointmentId);
  }

  /** Doctors only (the service checks). Sending again replaces what was sent. */
  @Post()
  @HttpCode(200)
  @RequireStaffPermission('editRecords')
  @Audit('update', 'visit_summary')
  send(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
    @Body() body: SendVisitSummaryDto,
  ) {
    return this.summaries.send(user.id, clinicId, appointmentId, body);
  }
}

/** The patient's side. */
@Controller('visit-summaries')
export class PatientVisitSummariesController {
  constructor(private readonly summaries: VisitSummariesService) {}

  /**
   * The link in the message is the permission, with the patient's year of
   * birth. A POST keeps that out of the address.
   */
  @Public()
  @Post('open')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  open(@Body() body: OpenVisitSummaryDto) {
    return this.summaries.open(body);
  }

  @Get(':appointmentId')
  mine(
    @CurrentUser() user: AuthenticatedUser,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.summaries.mine(user.id, appointmentId);
  }
}
