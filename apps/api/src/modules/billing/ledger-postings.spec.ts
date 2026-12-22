import type { LedgerLine } from '../ledger/ledger';
import { invoiceTotals } from './invoice-totals';
import {
  claimLines,
  countedCashLines,
  onlinePaymentLines,
  payerChangeLines,
  paymentLines,
  refundLines,
  visitLines,
} from './ledger-postings';

const sum = (lines: LedgerLine[]) => lines.reduce((t, l) => t + l.amount, 0);
/** Every account after all of these, without the ones back at 0. */
const balances = (...postings: LedgerLine[][]) => {
  const all: Record<string, number> = {};
  for (const l of postings.flat()) {
    all[l.account] = (all[l.account] ?? 0) + l.amount;
  }
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== 0));
};

describe('what billing writes in the ledger', () => {
  // 1,500 at 80% cover and 333 uncovered, less 10%.
  const totals = invoiceTotals(
    [
      { price: 1500, coverPercent: 80 },
      { price: 333, coverPercent: 0 },
    ],
    10,
    0,
  );

  it('earns a visit at full price, and settles the patient', () => {
    const visit = visitLines(totals, 'state_life', 0);
    expect(sum(visit)).toBe(0);
    expect(balances(visit, paymentLines('cash', totals.total))).toEqual({
      cash: 570,
      payers: 1200,
      discounts: 63,
      service_income: -1833,
    });
  });

  it('holds an advance as the patient’s until the visit finishes', () => {
    const advance = paymentLines('jazzcash', 500);
    expect(balances(advance)).toEqual({ jazzcash: 500, patients: -500 });
    // Paid more than it came to: the practice still owes them the rest.
    const small = invoiceTotals([{ price: 300, coverPercent: 0 }], 0, 500);
    expect(balances(advance, visitLines(small, 'self_pay', 0)).patients).toBe(
      -200,
    );
  });

  it('gives back an advance, or takes a finished visit’s refund off income', () => {
    expect(
      balances(paymentLines('cash', 500), refundLines('cash', 500, false)),
    ).toEqual({});
    const visit = invoiceTotals([{ price: 500, coverPercent: 0 }], 0, 500);
    expect(
      balances(
        paymentLines('card', 500),
        visitLines(visit, 'self_pay', 0),
        refundLines('cash', 200, true),
      ),
    ).toEqual({ card: 500, cash: -200, refunds: 200, service_income: -500 });
  });

  it('puts the patient’s share on the payer when it’s billed to them', () => {
    expect(balances(visitLines(totals, 'state_life', totals.total))).toEqual({
      payers: 1770,
      discounts: 63,
      service_income: -1833,
    });
  });

  it('follows a claim through any order of statuses', () => {
    const at = (
      status: 'submitted' | 'in_review' | 'approved' | 'rejected' | 'paid',
      approvedAmount: number | null = null,
    ) => ({ amount: 1200, status, approvedAmount });
    const steps = [
      at('submitted'),
      at('in_review'),
      at('rejected'),
      at('approved', 1000),
      at('paid', 900),
      at('paid', 1200),
      at('in_review', 1200),
      at('paid', 1100),
    ];
    const postings = steps
      .slice(1)
      .map((s, i) => claimLines('efu', steps[i]!, s));
    expect(postings.map(sum)).toEqual(postings.map(() => 0));
    // Nothing changes hands between submitted and in review.
    expect(balances(postings[0]!)).toEqual({});
    expect(balances(postings[0]!, postings[1]!)).toEqual({
      claim_shortfall: 1200,
      payers: -1200,
    });
    expect(balances(...postings)).toEqual({
      bank: 1100,
      claim_shortfall: 100,
      payers: -1200,
    });
  });

  it('makes cash what was counted', () => {
    expect(balances(countedCashLines(-500))).toEqual({
      cash: -500,
      cash_over_short: 500,
    });
  });

  it('pays a bill sent to the app through CareConnect, which owes the practice', () => {
    const visit = invoiceTotals([{ price: 2000, coverPercent: 0 }], 0, 0);
    const { practice, careconnect } = onlinePaymentLines(2000, 'practice-1');
    expect(sum(practice)).toBe(0);
    expect(sum(careconnect)).toBe(0);
    // The visit was owed by the patient; now CareConnect owes it, less 1.5%.
    expect(balances(visitLines(visit, 'self_pay', 0), practice)).toEqual({
      due_from_careconnect: 1970,
      gateway_fees: 30,
      service_income: -2000,
    });
    expect(careconnect).toEqual([
      { account: 'gateway', amount: 1970 },
      { account: 'owed_to_partners', amount: -1970, partnerId: 'practice-1' },
    ]);
  });

  it('moves a finished bill to Sehat Card without touching income', () => {
    // 2,000 consultation, 10% off, self-pay; then Sehat Card pays all of it.
    const before = invoiceTotals([{ price: 2000, coverPercent: 0 }], 10, 0);
    const after = invoiceTotals([{ price: 2000, coverPercent: 100 }], 10, 0);
    const change = payerChangeLines(before, after, 'sehat_card');
    expect(sum(change)).toBe(0);
    expect(balances(visitLines(before, 'self_pay', 0), change)).toEqual(
      balances(visitLines(after, 'sehat_card', 0)),
    );
    expect(balances(visitLines(before, 'self_pay', 0), change)).toEqual({
      payers: 2000,
      service_income: -2000,
    });
  });
});
