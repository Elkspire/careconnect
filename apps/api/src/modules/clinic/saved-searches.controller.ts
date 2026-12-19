import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireStaffPermission } from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { SavePatientSearchDto } from './clinic.dto';
import { SavedSearchesService } from './saved-searches.service';

/**
 * The caller's own saved searches on the Patients page. Filters only, no
 * patients: running one is a search like any other.
 */
@Controller('clinics/:clinicId/patient-searches')
export class SavedSearchesController {
  constructor(private readonly searches: SavedSearchesService) {}

  @Get()
  @RequireStaffPermission('viewRecords', 'manageSchedule')
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
  ) {
    return this.searches.list(clinicId, user.id);
  }

  @Post()
  @RequireStaffPermission('viewRecords', 'manageSchedule')
  save(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: SavePatientSearchDto,
  ) {
    return this.searches.save(clinicId, user.id, body);
  }

  @Delete(':searchId')
  @RequireStaffPermission('viewRecords', 'manageSchedule')
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('searchId', ParseUUIDPipe) searchId: string,
  ) {
    return this.searches.remove(clinicId, user.id, searchId);
  }
}
