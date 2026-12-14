import {
  addInvoiceItemSchema,
  billableServiceSchema,
  discountPresetSchema,
  payerCoverRulesSchema,
  paymentRequestSchema,
  sandboxApproveSchema,
  settleInvoiceSchema,
  updateClaimSchema,
  updateInvoiceSchema,
} from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';

export class BillableServiceDto extends createZodDto(billableServiceSchema) {}
export class DiscountPresetDto extends createZodDto(discountPresetSchema) {}
export class PayerCoverRulesDto extends createZodDto(payerCoverRulesSchema) {}
export class UpdateInvoiceDto extends createZodDto(updateInvoiceSchema) {}
export class AddInvoiceItemDto extends createZodDto(addInvoiceItemSchema) {}
export class SettleInvoiceDto extends createZodDto(settleInvoiceSchema) {}
export class PaymentRequestDto extends createZodDto(paymentRequestSchema) {}
export class SandboxApproveDto extends createZodDto(sandboxApproveSchema) {}
export class UpdateClaimDto extends createZodDto(updateClaimSchema) {}
