import type {
  ClaimStatus,
  PatientPayer,
  PaymentMethod,
} from '@careconnect/shared-types';
import type { LedgerLine } from '../ledger/ledger';
import type { InvoiceTotals } from './invoice-totals';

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
