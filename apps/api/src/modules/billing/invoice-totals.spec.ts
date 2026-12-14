import {
  coverPercentFor,
  invoiceTotals,
  percentOf,
  type CoverRule,
} from './invoice-totals';

describe('percentOf', () => {
  it('rounds to whole rupees, half up', () => {
    expect(percentOf(1500, 80)).toBe(1200);
    expect(percentOf(333, 50)).toBe(167);
    expect(percentOf(999, 10)).toBe(100);
    expect(percentOf(0, 100)).toBe(0);
  });
});

describe('invoiceTotals', () => {
  const consult = { price: 1500, coverPercent: 0 };
  const nebulisation = { price: 400, coverPercent: 0 };

  it('self-pay with nothing off: the patient pays the lot', () => {
    expect(invoiceTotals([consult, nebulisation], 0, 0)).toEqual({
      subtotal: 1900,
      cover: 0,
      discount: 0,
      total: 1900,
      paid: 0,
      balance: 1900,
    });
  });

  it('takes the payer’s cover line by line', () => {
    // An insurer at 80% of the consultation only.
    const totals = invoiceTotals(
      [{ ...consult, coverPercent: 80 }, nebulisation],
      0,
      0,
    );
    expect(totals.cover).toBe(1200);
    expect(totals.total).toBe(700);
  });

  it('discounts only what the patient would pay, after cover', () => {
    // Senior citizen 10% on (1900 - 1200) = 70.
    const totals = invoiceTotals(
      [{ ...consult, coverPercent: 80 }, nebulisation],
      10,
      0,
    );
    expect(totals.discount).toBe(70);
    expect(totals.total).toBe(630);
  });

  it('a 100% discount or full cover leaves nothing to pay', () => {
    expect(invoiceTotals([consult, nebulisation], 100, 0).total).toBe(0);
    expect(invoiceTotals([{ ...consult, coverPercent: 100 }], 0, 0).total).toBe(
      0,
    );
  });

  it('subtracts what was paid in advance', () => {
    const totals = invoiceTotals([consult, nebulisation], 0, 1500);
    expect(totals.total).toBe(1900);
    expect(totals.balance).toBe(400);
  });

  it('an empty invoice is all zeros', () => {
    expect(invoiceTotals([], 50, 0)).toEqual({
      subtotal: 0,
      cover: 0,
      discount: 0,
      total: 0,
      paid: 0,
      balance: 0,
    });
  });
});

describe('coverPercentFor', () => {
  const rules: CoverRule[] = [
    { payer: 'sehat_card', category: 'consultation', percent: 100 },
    { payer: 'sehat_card', category: 'lab', percent: 100 },
    { payer: 'state_life', category: 'consultation', percent: 80 },
  ];

  it('finds the payer’s share of a category', () => {
    expect(coverPercentFor(rules, 'sehat_card', 'lab')).toBe(100);
    expect(coverPercentFor(rules, 'state_life', 'consultation')).toBe(80);
  });

  it('is 0 where the payer has no rule, and always for self-pay', () => {
    expect(coverPercentFor(rules, 'state_life', 'lab')).toBe(0);
    expect(coverPercentFor(rules, 'jubilee', 'consultation')).toBe(0);
    expect(coverPercentFor(rules, 'self_pay', 'consultation')).toBe(0);
  });
});
