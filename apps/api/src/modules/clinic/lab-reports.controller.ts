import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseInterceptors,
} from '@nestjs/common';
import { Audit } from '../../common/decorators/audit.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireStaffPermission } from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { AuditLogInterceptor } from '../../common/interceptors/audit-log.interceptor';
import { SaveLabReportDto } from '../labs/lab-reports.dto';
import { LabReportsService } from '../labs/lab-reports.service';
import { ClinicService } from './clinic.service';

const PATIENT = 'patients/:patientId/lab-reports';
const FAMILY = 'patients/:patientId/family/:familyMemberId/lab-reports';

/** The path's own params: whose record, and where. */
interface RecordPath {
  clinicId: string;
  patientId: string;
  familyMemberId?: string;
}

/** The record's Labs tab. The patient sees a report as soon as it's saved. */
@Controller('clinics/:clinicId')
@UseInterceptors(AuditLogInterceptor)
export class ClinicLabReportsController {
  constructor(
    private readonly clinicService: ClinicService,
    private readonly labReports: LabReportsService,
  ) {}

  @Get(PATIENT)
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'lab_reports')
  list(@CurrentUser() user: AuthenticatedUser, @Param() record: RecordPath) {
    return this.listFor(user, record);
  }

  @Get(FAMILY)
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'lab_reports')
  listFamily(
    @CurrentUser() user: AuthenticatedUser,
    @Param() record: RecordPath,
  ) {
    return this.listFor(user, record);
  }

  @Post(PATIENT)
  @RequireStaffPermission('editRecords')
  @Audit('create', 'lab_report')
  add(
    @CurrentUser() user: AuthenticatedUser,
    @Param() record: RecordPath,
    @Body() body: SaveLabReportDto,
  ) {
    return this.addFor(user, record, body);
  }

  @Post(FAMILY)
  @RequireStaffPermission('editRecords')
  @Audit('create', 'lab_report')
  addFamily(
    @CurrentUser() user: AuthenticatedUser,
    @Param() record: RecordPath,
    @Body() body: SaveLabReportDto,
  ) {
    return this.addFor(user, record, body);
  }

  @Put(`${PATIENT}/:reportId`)
  @RequireStaffPermission('editRecords')
  @Audit('update', 'lab_report')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param() record: RecordPath,
    @Param('reportId', ParseUUIDPipe) reportId: string,
    @Body() body: SaveLabReportDto,
  ) {
    return this.updateFor(user, record, reportId, body);
  }

  @Put(`${FAMILY}/:reportId`)
  @RequireStaffPermission('editRecords')
  @Audit('update', 'lab_report')
  updateFamily(
    @CurrentUser() user: AuthenticatedUser,
    @Param() record: RecordPath,
    @Param('reportId', ParseUUIDPipe) reportId: string,
    @Body() body: SaveLabReportDto,
  ) {
    return this.updateFor(user, record, reportId, body);
  }

  @Delete(`${PATIENT}/:reportId`)
  @RequireStaffPermission('editRecords')
  @Audit('delete', 'lab_report')
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param() record: RecordPath,
    @Param('reportId', ParseUUIDPipe) reportId: string,
  ) {
    return this.removeFor(user, record, reportId);
  }

  @Delete(`${FAMILY}/:reportId`)
  @RequireStaffPermission('editRecords')
  @Audit('delete', 'lab_report')
  removeFamily(
    @CurrentUser() user: AuthenticatedUser,
    @Param() record: RecordPath,
    @Param('reportId', ParseUUIDPipe) reportId: string,
  ) {
    return this.removeFor(user, record, reportId);
  }

  private async listFor(user: AuthenticatedUser, record: RecordPath) {
    const { organisationId, subjects } = await this.open(user, record);
    return this.labReports.listFor(organisationId, subjects);
  }

  private async addFor(
    user: AuthenticatedUser,
    record: RecordPath,
    body: SaveLabReportDto,
  ) {
    const { organisationId } = await this.open(user, record);
    return this.labReports.add(
      organisationId,
      record.clinicId,
      {
        patientId: record.patientId,
        familyMemberId: record.familyMemberId ?? null,
      },
      user.id,
      body,
    );
  }

  private async updateFor(
    user: AuthenticatedUser,
    record: RecordPath,
    reportId: string,
    body: SaveLabReportDto,
  ) {
    const { organisationId, subjects } = await this.open(user, record);
    return this.labReports.update(organisationId, subjects, reportId, body);
  }

  private async removeFor(
    user: AuthenticatedUser,
    record: RecordPath,
    reportId: string,
  ) {
    const { organisationId, subjects } = await this.open(user, record);
    return this.labReports.remove(organisationId, subjects, reportId);
  }

  private open(user: AuthenticatedUser, r: RecordPath) {
    return this.clinicService.recordOf(
      r.clinicId,
      user.id,
      r.patientId,
      r.familyMemberId,
    );
  }
}
