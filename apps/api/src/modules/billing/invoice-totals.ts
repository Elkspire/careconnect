import type { PatientPayer, ServiceCategory } from '@careconnect/shared-types';

/** Whole rupees, half up: Rs 1,500 at 80% is Rs 1,200; Rs 333 at 50% is Rs 167. */
export function percentOf(amount: number, percent: number): number {
  return Math.round((amount * percent) / 100);
}

export interface TotalsLine {
  price: number;
  coverPercent: number;
}

export interface InvoiceTotals {
  subtotal: number;
  /** What the payer (Sehat Card, an insurer, a panel) pays. */
  cover: number;
  discount: number;
  /** What the patient owes for the visit, before anything already paid. */
  total: number;
  paid: number;
  /** Still to collect. */
  balance: number;
}

/**
 * The prototype's sums: the payer's cover comes off each line, the
 * discount off what's left (a discount is the clinic's, so it never
 * reduces what an insurer pays), then whatever was paid in advance.
 */
export function invoiceTotals(
  lines: readonly TotalsLine[],
  discountPercent: number,
  paid: number,
): InvoiceTotals {
  const subtotal = lines.reduce((sum, l) => sum + l.price, 0);
  const cover = lines.reduce(
    (sum, l) => sum + percentOf(l.price, l.coverPercent),
    0,
  );
  const discount = percentOf(subtotal - cover, discountPercent);
  const total = subtotal - cover - discount;
  return { subtotal, cover, discount, total, paid, balance: total - paid };
}

export interface CoverRule {
  payer: PatientPayer;
  category: ServiceCategory;
  percent: number;
}

/** A payer's share of a category under the practice's rules; self-pay is 0. */
export function coverPercentFor(
  rules: readonly CoverRule[],
  payer: PatientPayer,
  category: ServiceCategory,
): number {
  if (payer === 'self_pay') return 0;
  return (
    rules.find((r) => r.payer === payer && r.category === category)?.percent ??
    0
  );
}
