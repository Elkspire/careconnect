import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { PrepayVisitDto } from './billing.dto';
import { PatientBillsService } from './patient-bills.service';

/**
 * Paying for a visit as it's booked, when its doctor asks for that: the
 * patient's pay page. The visit holds its slot meanwhile.
 */
@Controller('patients/me/appointments/:appointmentId/prepayment')
export class PrepaymentsController {
  constructor(private readonly bills: PatientBillsService) {}

  @Get()
  show(
    @CurrentUser() user: AuthenticatedUser,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.bills.prepayment(user.id, appointmentId);
  }

  /** By JazzCash, Easypaisa or card; the answer comes as for any bill (payments/:id). */
  @Post()
  pay(
    @CurrentUser() user: AuthenticatedUser,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Body() body: PrepayVisitDto,
  ) {
    return this.bills.prepay(user.id, appointmentId, body);
  }
}
