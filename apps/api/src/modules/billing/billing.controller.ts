import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import {
  RequireClinicRole,
  RequireStaffPermission,
} from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { requestOrigin } from '../../common/util/request-origin';
import {
  AddInvoiceItemDto,
  BillableServiceDto,
  BillingDetailsDto,
  CloseDayDto,
  DayCloseQueryDto,
  DiscountPresetDto,
  PayerCoverRulesDto,
  PaymentRequestDto,
  RefundPaymentDto,
  ReopenDayDto,
  SettleInvoiceDto,
  UpdateClaimDto,
  UpdateInvoiceDto,
} from './billing.dto';
import { BillingService } from './billing.service';
import { ClaimsService } from './claims.service';
import { DayCloseService } from './day-close.service';
import { PatientBillsService } from './patient-bills.service';
import { ReceiptsService } from './receipts.service';
import { RefundsService } from './refunds.service';

/**
 * The front desk's Billing screen (billingPayments) and the owner's price
 * list, discount presets and payer cover, which are the practice's, shared
 * by its branches.
 */
@Controller('clinics')
export class BillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly claims: ClaimsService,
    private readonly dayClose: DayCloseService,
    private readonly receipts: ReceiptsService,
    private readonly refunds: RefundsService,
    private readonly patientBills: PatientBillsService,
  ) {}

  @Get(':clinicId/billing/settings')
  @RequireStaffPermission('billingPayments')
  settings(@Param('clinicId') clinicId: string) {
    return this.billing.settings(clinicId);
  }

  @Post(':clinicId/billing/services')
  @RequireClinicRole('owner')
  addService(
    @Param('clinicId') clinicId: string,
    @Body() body: BillableServiceDto,
  ) {
    return this.billing.addService(clinicId, body);
  }

  @Put(':clinicId/billing/services/:serviceId')
  @RequireClinicRole('owner')
  updateService(
    @Param('clinicId') clinicId: string,
    @Param('serviceId', ParseUUIDPipe) serviceId: string,
    @Body() body: BillableServiceDto,
  ) {
    return this.billing.updateService(clinicId, serviceId, body);
  }

  @Delete(':clinicId/billing/services/:serviceId')
  @RequireClinicRole('owner')
  @HttpCode(204)
  async deleteService(
    @Param('clinicId') clinicId: string,
    @Param('serviceId', ParseUUIDPipe) serviceId: string,
  ) {
    await this.billing.deleteService(clinicId, serviceId);
  }

  @Post(':clinicId/billing/discounts')
  @RequireClinicRole('owner')
  addDiscount(
    @Param('clinicId') clinicId: string,
    @Body() body: DiscountPresetDto,
  ) {
    return this.billing.addDiscount(clinicId, body);
  }

  @Delete(':clinicId/billing/discounts/:discountId')
  @RequireClinicRole('owner')
  @HttpCode(204)
  async deleteDiscount(
    @Param('clinicId') clinicId: string,
    @Param('discountId', ParseUUIDPipe) discountId: string,
  ) {
    await this.billing.deleteDiscount(clinicId, discountId);
  }

  @Put(':clinicId/billing/cover-rules')
  @RequireClinicRole('owner')
  saveCoverRules(
    @Param('clinicId') clinicId: string,
    @Body() body: PayerCoverRulesDto,
  ) {
    return this.billing.saveCoverRules(clinicId, body);
  }

  /** The practice's NTN, and this branch's opening float. */
  @Put(':clinicId/billing/details')
  @RequireClinicRole('owner')
  saveDetails(
    @Param('clinicId') clinicId: string,
    @Body() body: BillingDetailsDto,
  ) {
    return this.billing.saveDetails(clinicId, body);
  }

  /** A day's collections and cash drawer; today unless ?date= says. */
  @Get(':clinicId/day-close')
  @RequireStaffPermission('billingPayments')
  day(@Param('clinicId') clinicId: string, @Query() query: DayCloseQueryDto) {
    return this.dayClose.day(clinicId, query.date);
  }

  @Post(':clinicId/day-close')
  @RequireStaffPermission('billingPayments')
  closeDay(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: CloseDayDto,
  ) {
    return this.dayClose.close(clinicId, body, user.id);
  }

  @Post(':clinicId/day-close/reopen')
  @RequireClinicRole('owner')
  @HttpCode(200)
  reopenDay(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: ReopenDayDto,
  ) {
    return this.dayClose.reopen(clinicId, body.date, user.id);
  }

  /** Who to collect from today, and what's been taken. */
  @Get(':clinicId/billing/desk')
  @RequireStaffPermission('billingPayments')
  desk(@Param('clinicId') clinicId: string) {
    return this.billing.desk(clinicId);
  }

  /** The visit's invoice, opened on first look. */
  @Post(':clinicId/appointments/:appointmentId/invoice')
  @RequireStaffPermission('billingPayments')
  @HttpCode(200)
  openInvoice(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.billing.openInvoice(clinicId, appointmentId, user.id);
  }

  @Get(':clinicId/invoices/:invoiceId')
  @RequireStaffPermission('billingPayments')
  invoice(
    @Param('clinicId') clinicId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
  ) {
    return this.billing.invoice(clinicId, invoiceId);
  }

  @Put(':clinicId/invoices/:invoiceId')
  @RequireStaffPermission('billingPayments')
  updateInvoice(
    @Param('clinicId') clinicId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() body: UpdateInvoiceDto,
  ) {
    return this.billing.updateInvoice(clinicId, invoiceId, body);
  }

  @Post(':clinicId/invoices/:invoiceId/items')
  @RequireStaffPermission('billingPayments')
  addItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() body: AddInvoiceItemDto,
  ) {
    return this.billing.addItem(clinicId, invoiceId, body.serviceId, user.id);
  }

  @Delete(':clinicId/invoices/:invoiceId/items/:itemId')
  @RequireStaffPermission('billingPayments')
  removeItem(
    @Param('clinicId') clinicId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.billing.removeItem(clinicId, invoiceId, itemId);
  }

  /**
   * Takes the balance; once the doctor has finished, ends the visit. "app"
   * ends it and leaves the balance for the patient to pay in the app.
   */
  @Post(':clinicId/invoices/:invoiceId/settle')
  @RequireStaffPermission('billingPayments')
  @HttpCode(200)
  async settle(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() body: SettleInvoiceDto,
  ) {
    const result = await this.billing.settle(
      clinicId,
      invoiceId,
      body,
      user.id,
    );
    if (result.sentToPatient) {
      await this.patientBills.tellBillSent(clinicId, invoiceId);
    }
    return result;
  }

  /** Emails the patient their receipt. */
  @Post(':clinicId/invoices/:invoiceId/payments/:paymentId/send')
  @RequireStaffPermission('billingPayments')
  @HttpCode(200)
  sendReceipt(
    @Param('clinicId') clinicId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
  ) {
    return this.receipts.send(clinicId, invoiceId, paymentId);
  }

  /**
   * Gives back all or part of a payment, once the visit is over. The route
   * lets the Billing screen in; giving money back also needs issueRefunds,
   * checked (and a refusal recorded in the audit trail) by RefundsService.
   */
  @Post(':clinicId/invoices/:invoiceId/payments/:paymentId/refund')
  @RequireStaffPermission('billingPayments')
  refundPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request & { clinicRole?: string },
    @Param('clinicId') clinicId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() body: RefundPaymentDto,
  ) {
    return this.refunds.refund(clinicId, invoiceId, paymentId, body, {
      userId: user.id,
      role: req.clinicRole ?? 'unknown',
      ...requestOrigin(req),
    });
  }

  /** Sends the balance to the patient's JazzCash or Easypaisa to approve. */
  @Post(':clinicId/invoices/:invoiceId/payment-requests')
  @RequireStaffPermission('billingPayments')
  requestPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() body: PaymentRequestDto,
  ) {
    return this.billing.requestPayment(clinicId, invoiceId, body, user.id);
  }

  @Get(':clinicId/payment-requests/:requestId')
  @RequireStaffPermission('billingPayments')
  paymentRequest(
    @Param('clinicId') clinicId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
  ) {
    return this.billing.requestStatus(clinicId, { id: requestId });
  }

  @Post(':clinicId/payment-requests/:requestId/cancel')
  @RequireStaffPermission('billingPayments')
  @HttpCode(200)
  cancelPaymentRequest(
    @Param('clinicId') clinicId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
  ) {
    return this.billing.cancelRequest(clinicId, requestId);
  }

  /** The branch's insurance claims, newest first, each with its history. */
  @Get(':clinicId/claims')
  @RequireStaffPermission('billingPayments')
  listClaims(@Param('clinicId') clinicId: string) {
    return this.claims.list(clinicId);
  }

  @Put(':clinicId/claims/:claimId')
  @RequireStaffPermission('billingPayments')
  updateClaim(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('claimId', ParseUUIDPipe) claimId: string,
    @Body() body: UpdateClaimDto,
  ) {
    return this.claims.update(clinicId, claimId, body, user.id);
  }
}
