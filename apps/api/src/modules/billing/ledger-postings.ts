import type {
  ClaimStatus,
  PatientPayer,
  PaymentMethod,
} from '@careconnect/shared-types';
import type { LedgerLine } from '../ledger/ledger';
import { percentOf, type InvoiceTotals } from './invoice-totals';

/**
 * What desk billing writes in the practice's books. ledger_catch_up() in
 * 0056_ledger.sql does the same sums for what was recorded before it.
 */

/** Money in. Until the visit finishes, the patient is in credit by it. */
export function paymentLines(
  method: PaymentMethod,
  amount: number,
): LedgerLine[] {
  return [
    { account: method, amount },
    { account: 'patients', amount: -amount },
  ];
}

/**
 * The payment provider's cut of money paid in the app, which the practice
 * bears. A placeholder, as docs/ledger.md says; CareConnect takes no
 * commission on bills.
 */
export const ONLINE_GATEWAY_FEE_PERCENT = 1.5;

/**
 * A bill paid in the app, into CareConnect's payment account: in the
 * practice's books CareConnect now owes it (less the provider's fee), and
 * in CareConnect's the provider holds the money and the practice is owed.
 */
export function onlinePaymentLines(
  amount: number,
  practiceId: string,
): { practice: LedgerLine[]; careconnect: LedgerLine[] } {
  const fee = percentOf(amount, ONLINE_GATEWAY_FEE_PERCENT);
  const net = amount - fee;
  return {
    practice: [
      { account: 'due_from_careconnect', amount: net },
      { account: 'gateway_fees', amount: fee },
      { account: 'patients', amount: -amount },
    ],
    careconnect: [
      { account: 'gateway', amount: net },
      { account: 'owed_to_partners', amount: -net, partnerId: practiceId },
    ],
  };
}

/**
 * A finished visit's payer changed afterwards (the patient used their
 * Sehat Card in the app): what the visit posted, moved to the new sums.
 * Income doesn't change; who owes it, and the discount on it, do.
 */
export function payerChangeLines(
  before: Pick<InvoiceTotals, 'cover' | 'discount' | 'total'>,
  after: Pick<InvoiceTotals, 'cover' | 'discount' | 'total'>,
  payer: PatientPayer,
): LedgerLine[] {
  return [
    { account: 'patients', amount: after.total - before.total },
    { account: 'payers', amount: after.cover - before.cover, payer },
    { account: 'discounts', amount: after.discount - before.discount },
  ];
}

/**
 * Money given back. An advance on a cancelled visit was the patient's all
 * along; a finished visit was already earned, so it comes off income.
 */
export function refundLines(
  method: PaymentMethod,
  amount: number,
  visitFinished: boolean,
): LedgerLine[] {
  return [
    { account: visitFinished ? 'refunds' : 'patients', amount },
    { account: method, amount: -amount },
  ];
}

/**
 * Money paid in the app sent back through the provider that took it.
 * CareConnect pays it out of what it holds, so the practice is owed that
 * much less; the provider's fee on the payment isn't returned, so it stays
 * a cost. Like a desk refund, an advance comes off what the patient is in
 * credit and a finished visit's comes off income.
 */
export function gatewayRefundLines(
  amount: number,
  visitFinished: boolean,
  practiceId: string,
): { practice: LedgerLine[]; careconnect: LedgerLine[] } {
  return {
    practice: [
      { account: visitFinished ? 'refunds' : 'patients', amount },
      { account: 'due_from_careconnect', amount: -amount },
    ],
    careconnect: [
      { account: 'owed_to_partners', amount, partnerId: practiceId },
      { account: 'gateway', amount: -amount },
    ],
  };
}

/**
 * A finished visit: earned at full price, owed by the patient and the
 * payer, less the discount. `billToPayer` is the patient's share put on
 * the payer's claim.
 */
export function visitLines(
  totals: Pick<InvoiceTotals, 'subtotal' | 'cover' | 'discount' | 'total'>,
  payer: PatientPayer,
  billToPayer: number,
): LedgerLine[] {
  return [
    { account: 'patients', amount: totals.total - billToPayer },
    { account: 'payers', amount: totals.cover + billToPayer, payer },
    { account: 'discounts', amount: totals.discount },
    { account: 'service_income', amount: -totals.subtotal },
  ];
}

interface ClaimState {
  amount: number;
  status: ClaimStatus;
  approvedAmount: number | null;
}

/** How much of a claim has been paid, and how much never will be. */
function claimOutcome({ amount, status, approvedAmount }: ClaimState) {
  const approved = approvedAmount ?? 0;
  return {
    paid: status === 'paid' ? approved : 0,
    shortfall:
      status === 'rejected'
        ? amount
        : status === 'approved' || status === 'paid'
          ? amount - approved
          : 0,
  };
}

/**
 * A claim's step. Claims can move between any two statuses (a rejection
 * appealed, a wrong click), so it's the difference between the two.
 */
export function claimLines(
  payer: PatientPayer,
  before: ClaimState,
  after: ClaimState,
): LedgerLine[] {
  const was = claimOutcome(before);
  const is = claimOutcome(after);
  const paid = is.paid - was.paid;
  const shortfall = is.shortfall - was.shortfall;
  return [
    { account: 'bank', amount: paid },
    { account: 'claim_shortfall', amount: shortfall },
    { account: 'payers', amount: -(paid + shortfall), payer },
  ];
}

/** The drawer counted: over is cash found, short is cash lost. */
export function countedCashLines(over: number): LedgerLine[] {
  return [
    { account: 'cash', amount: over },
    { account: 'cash_over_short', amount: -over },
  ];
}
