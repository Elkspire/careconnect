import {
  addInvoiceItemSchema,
  billableServiceSchema,
  discountPresetSchema,
  payerCoverRulesSchema,
  settleInvoiceSchema,
  updateInvoiceSchema,
} from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';

export class BillableServiceDto extends createZodDto(billableServiceSchema) {}
export class DiscountPresetDto extends createZodDto(discountPresetSchema) {}
export class PayerCoverRulesDto extends createZodDto(payerCoverRulesSchema) {}
export class UpdateInvoiceDto extends createZodDto(updateInvoiceSchema) {}
export class AddInvoiceItemDto extends createZodDto(addInvoiceItemSchema) {}
export class SettleInvoiceDto extends createZodDto(settleInvoiceSchema) {}
