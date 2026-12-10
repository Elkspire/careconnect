import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireStaffPermission } from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import {
  DeclineAppointmentRequestDto,
  ScheduleDayQueryDto,
  StaffCreateAppointmentDto,
} from './booking.dto';
import { ClinicScheduleService } from './clinic-schedule.service';

/**
 * The clinic's Schedule screen. Rescheduling and cancelling go through
 * /booking/appointments/*, which let staff with manageSchedule do both.
 */
@Controller('clinics/:clinicId')
export class ClinicScheduleController {
  constructor(private readonly schedule: ClinicScheduleService) {}

  @Get('schedule')
  @RequireStaffPermission('manageSchedule')
  getDay(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Query() query: ScheduleDayQueryDto,
  ) {
    return this.schedule.getDay(clinicId, user.id, query.date);
  }

  @Post('appointments')
  @RequireStaffPermission('manageSchedule')
  createAppointment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: StaffCreateAppointmentDto,
  ) {
    return this.schedule.createAppointment(clinicId, user.id, body);
  }

  /** Asks the patient to book again. */
  @Post('appointments/:appointmentId/no-show')
  @HttpCode(200)
  @RequireStaffPermission('manageSchedule')
  markNoShow(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.schedule.markNoShow(clinicId, user.id, appointmentId);
  }

  /** Patients' own bookings for doctors who accept them first ("Approve app bookings"). */
  @Get('appointment-requests')
  @RequireStaffPermission('acceptAppointmentRequests')
  listRequests(@Param('clinicId') clinicId: string) {
    return this.schedule.listRequests(clinicId);
  }

  @Post('appointment-requests/:appointmentId/accept')
  @RequireStaffPermission('acceptAppointmentRequests')
  acceptRequest(
    @Param('clinicId') clinicId: string,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.schedule.acceptRequest(clinicId, appointmentId);
  }

  @Post('appointment-requests/:appointmentId/decline')
  @RequireStaffPermission('acceptAppointmentRequests')
  declineRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Body() body: DeclineAppointmentRequestDto,
  ) {
    return this.schedule.declineRequest(clinicId, user.id, appointmentId, body);
  }
}
