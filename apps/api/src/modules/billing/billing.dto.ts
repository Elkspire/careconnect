import {
  addInvoiceItemSchema,
  billableServiceSchema,
  billingDetailsSchema,
  businessDateSchema,
  closeDaySchema,
  discountPresetSchema,
  matchWebhookSchema,
  payerCoverRulesSchema,
  payBillsSchema,
  prepayVisitSchema,
  paymentRequestSchema,
  refundPaymentSchema,
  reopenDaySchema,
  sandboxApproveSchema,
  sandboxCardSchema,
  settleInvoiceSchema,
  updateClaimSchema,
  updateInvoiceSchema,
} from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export class BillableServiceDto extends createZodDto(billableServiceSchema) {}
export class DiscountPresetDto extends createZodDto(discountPresetSchema) {}
export class PayerCoverRulesDto extends createZodDto(payerCoverRulesSchema) {}
export class UpdateInvoiceDto extends createZodDto(updateInvoiceSchema) {}
export class AddInvoiceItemDto extends createZodDto(addInvoiceItemSchema) {}
export class SettleInvoiceDto extends createZodDto(settleInvoiceSchema) {}
export class PaymentRequestDto extends createZodDto(paymentRequestSchema) {}
export class SandboxApproveDto extends createZodDto(sandboxApproveSchema) {}
export class SandboxCardDto extends createZodDto(sandboxCardSchema) {}
export class PayBillsDto extends createZodDto(payBillsSchema) {}
export class PrepayVisitDto extends createZodDto(prepayVisitSchema) {}
export class UpdateClaimDto extends createZodDto(updateClaimSchema) {}
export class BillingDetailsDto extends createZodDto(billingDetailsSchema) {}
export class DayCloseQueryDto extends createZodDto(
  z.object({ date: businessDateSchema.optional() }),
) {}
export class CloseDayDto extends createZodDto(closeDaySchema) {}
export class RefundPaymentDto extends createZodDto(refundPaymentSchema) {}
export class ReopenDayDto extends createZodDto(reopenDaySchema) {}
export class MatchWebhookDto extends createZodDto(matchWebhookSchema) {}
