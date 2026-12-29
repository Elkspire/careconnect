import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { Audit } from '../../common/decorators/audit.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireStaffPermission } from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { AuditLogInterceptor } from '../../common/interceptors/audit-log.interceptor';
import {
  EmailRecipientQueryDto,
  ScheduledEmailDto,
} from './scheduled-emails.dto';
import { ScheduledEmailsService } from './scheduled-emails.service';

/**
 * A clinic's emails to its patients, for staff who may message patients.
 * Writing one and cancelling one are on the audit trail.
 */
@Controller('clinics/:clinicId/scheduled-emails')
@UseInterceptors(AuditLogInterceptor)
@RequireStaffPermission('messagePatients')
export class ScheduledEmailsController {
  constructor(private readonly emails: ScheduledEmailsService) {}

  @Get()
  list(@Param('clinicId') clinicId: string) {
    return this.emails.list(clinicId);
  }

  @Get('recipients')
  recipients(
    @Param('clinicId') clinicId: string,
    @Query() query: EmailRecipientQueryDto,
  ) {
    return this.emails.recipients(clinicId, query.q);
  }

  @Post()
  @Audit('create', 'scheduled_email')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: ScheduledEmailDto,
  ) {
    return this.emails.create(clinicId, user.id, body);
  }

  @Get(':id')
  detail(
    @Param('clinicId') clinicId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.emails.detail(clinicId, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Audit('update', 'scheduled_email')
  cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.emails.cancel(clinicId, id, user.id);
  }
}
