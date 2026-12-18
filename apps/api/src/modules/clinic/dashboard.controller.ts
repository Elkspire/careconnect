import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireStaffPermission } from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { SaveDashboardDto } from './clinic.dto';
import { DashboardService } from './dashboard.service';

/** The clinic dashboard. The alerts, requests and queue on it come from their own routes. */
@Controller('clinics/:clinicId/dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  /** Counts only: no patient is named, so it isn't on the audit trail. */
  @Get()
  @RequireStaffPermission('viewRecords', 'manageSchedule')
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
  ) {
    return this.dashboard.get(clinicId, user.id);
  }

  /** The caller's own widgets, at every branch they work at. */
  @Put('widgets')
  @RequireStaffPermission('viewRecords', 'manageSchedule')
  save(@CurrentUser() user: AuthenticatedUser, @Body() body: SaveDashboardDto) {
    return this.dashboard.save(user.id, body.widgets);
  }
}
