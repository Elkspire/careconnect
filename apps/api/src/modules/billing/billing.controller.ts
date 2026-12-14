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
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import {
  RequireClinicRole,
  RequireStaffPermission,
} from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import {
  AddInvoiceItemDto,
  BillableServiceDto,
  DiscountPresetDto,
  PayerCoverRulesDto,
  SettleInvoiceDto,
  UpdateInvoiceDto,
} from './billing.dto';
import { BillingService } from './billing.service';

/**
 * The front desk's Billing screen (billingPayments) and the owner's price
 * list, discount presets and payer cover, which are the practice's, shared
 * by its branches.
 */
@Controller('clinics')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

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

  /** Takes the balance; once the doctor has finished, ends the visit. */
  @Post(':clinicId/invoices/:invoiceId/settle')
  @RequireStaffPermission('billingPayments')
  @HttpCode(200)
  settle(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() body: SettleInvoiceDto,
  ) {
    return this.billing.settle(clinicId, invoiceId, body, user.id);
  }
}
