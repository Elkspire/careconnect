import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import { acceptSoapDraftSchema } from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';
import { Audit } from '../../common/decorators/audit.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireStaffPermission } from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { AuditLogInterceptor } from '../../common/interceptors/audit-log.interceptor';
import { SoapDraftsService } from './soap-drafts.service';

class AcceptSoapDraftDto extends createZodDto(acceptSoapDraftSchema) {}

/** A visit's drafted SOAP note, for the clinic: read, draft (again), accept. */
@Controller('clinics/:clinicId/appointments/:appointmentId/soap-draft')
@UseInterceptors(AuditLogInterceptor)
export class SoapDraftsController {
  constructor(private readonly drafts: SoapDraftsService) {}

  @Get()
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'soap_draft')
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.drafts.get(user.id, clinicId, appointmentId);
  }

  @Post()
  @RequireStaffPermission('editRecords')
  @Audit('create', 'soap_draft')
  generate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.drafts.generate(user.id, clinicId, appointmentId);
  }

  @Post('accept')
  @HttpCode(200)
  @RequireStaffPermission('editRecords')
  @Audit('update', 'soap_draft_acceptance')
  accept(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Body() body: AcceptSoapDraftDto,
  ) {
    return this.drafts.accept(user.id, clinicId, appointmentId, body);
  }
}
