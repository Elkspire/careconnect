import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { PayBillsDto } from './billing.dto';
import { PatientBillsService } from './patient-bills.service';

/**
 * The patient's Bills page: what they and their family owe at any
 * practice, paying it in the app, and their Sehat Card.
 */
@Controller('patients/me/bills')
export class PatientBillsController {
  constructor(private readonly bills: PatientBillsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.bills.list(user.id);
  }

  /** One bill, a family member's, or all of them, by JazzCash, Easypaisa or card. */
  @Post('payments')
  pay(@CurrentUser() user: AuthenticatedUser, @Body() body: PayBillsDto) {
    return this.bills.pay(user.id, body);
  }

  @Get('payments/:paymentId')
  payment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
  ) {
    return this.bills.state(user.id, paymentId);
  }

  @Post('payments/:paymentId/cancel')
  @HttpCode(200)
  cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
  ) {
    return this.bills.cancel(user.id, paymentId);
  }

  /** Checks the household's Sehat Card and puts the bill on it. */
  @Post(':appointmentId/sehat-card')
  @HttpCode(200)
  useSehatCard(
    @CurrentUser() user: AuthenticatedUser,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.bills.useSehatCard(user.id, appointmentId);
  }
}
