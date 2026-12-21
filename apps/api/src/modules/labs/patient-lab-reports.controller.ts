import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { LabReportsService } from './lab-reports.service';

/** The patient's own and their family's lab reports, at any practice. */
@Controller('patients/me/lab-reports')
export class PatientLabReportsController {
  constructor(private readonly labReports: LabReportsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.labReports.listMine(user.id);
  }

  @Get(':reportId')
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('reportId', ParseUUIDPipe) reportId: string,
  ) {
    return this.labReports.getMine(user.id, reportId);
  }
}
