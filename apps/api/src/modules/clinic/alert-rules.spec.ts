import {
  alertRuleSchema,
  type AlertRuleHit,
  type AlertRuleInput,
} from '@careconnect/validation';
import {
  type DatedVitals,
  missedSpell,
  ruleHits,
  sameHits,
} from './alert-rules';

const check = (day: string, values: Partial<DatedVitals>): DatedVitals => ({
  systolicMmhg: null,
  diastolicMmhg: null,
  pulseBpm: null,
  glucoseMgDl: null,
  spo2Percent: null,
  temperatureF: null,
  weightKg: null,
  ...values,
  day,
});
const bp = (checks: number, adultsOnly = true): AlertRuleInput => ({
  kind: 'reading',
  measure: 'systolic',
  direction: 'above',
  threshold: 160,
  checks,
  adultsOnly,
});

describe('ruleHits', () => {
  const now = check('2026-12-16', { systolicMmhg: 170 });

  it('is strictly past the threshold', () => {
    const at = check('2026-12-16', { systolicMmhg: 160 });
    expect(ruleHits([bp(1)], at, [], true)).toEqual([]);
    expect(ruleHits([bp(1)], now, [], true)).toHaveLength(1);
  });

  it('counts checks that measured it, skipping those that did not', () => {
    const others = check('2026-12-10', { pulseBpm: 70 });
    const high = check('2026-12-01', { systolicMmhg: 165 });
    const normal = check('2026-12-05', { systolicMmhg: 130 });
    expect(ruleHits([bp(2)], now, [], true)).toEqual([]);
    expect(ruleHits([bp(2)], now, [others, high], true)).toHaveLength(1);
    expect(ruleHits([bp(2)], now, [normal, high], true)).toEqual([]);
    // Not measured this time: nothing new to alert about.
    expect(ruleHits([bp(1)], others, [high], true)).toEqual([]);
  });

  it('leaves children out of adult rules', () => {
    expect(ruleHits([bp(1)], now, [], false)).toEqual([]);
    expect(ruleHits([bp(1, false)], now, [], false)).toHaveLength(1);
  });

  it('measures weight gain from the lowest in the window', () => {
    const rule: AlertRuleInput = {
      kind: 'weight_gain',
      threshold: 2,
      days: 7,
    };
    const today = check('2026-12-16', { weightKg: '72.3' });
    const earlier = [
      check('2026-12-14', { weightKg: '71.0' }),
      check('2026-12-09', { weightKg: '70.3' }),
      check('2026-12-08', { weightKg: '60.0' }),
    ];
    // 72.3 - 70.3 is 1.9999… in floating point.
    expect(ruleHits([rule], today, earlier, true)).toMatchObject([
      { gain: 2, value: 72.3 },
    ]);
    expect(ruleHits([rule], today, earlier.slice(0, 1), true)).toEqual([]);
    expect(ruleHits([rule], today, [], true)).toEqual([]);
  });
});

describe('sameHits', () => {
  it('ignores the order of keys and of hits', () => {
    const a: AlertRuleHit = {
      kind: 'weight_gain',
      value: 72,
      gain: 2,
      threshold: 2,
      days: 7,
    };
    const b: AlertRuleHit = {
      kind: 'missed_doses',
      drugName: 'Aspirin',
      days: 3,
      since: '2026-12-01',
    };
    const shuffled: AlertRuleHit = {
      days: 7,
      threshold: 2,
      gain: 2,
      value: 72,
      kind: 'weight_gain',
    };
    expect(sameHits([a, b], [b, shuffled])).toBe(true);
    expect(sameHits([a], [{ ...a, gain: 3 }])).toBe(false);
    expect(sameHits([a], [])).toBe(false);
  });
});

describe('missedSpell', () => {
  const daily = {
    frequency: 'daily' as const,
    timesPerDay: 2,
    days: null,
    startDate: '2026-12-01',
    endDate: null,
    stoppedOn: null,
  };
  const today = '2026-12-16';

  it('counts due days since the last one taken, up to yesterday', () => {
    expect(missedSpell(daily, '2026-12-12', '2026-12-01', today, 3)).toEqual({
      since: '2026-12-13',
      days: 3,
    });
    expect(missedSpell(daily, '2026-12-13', '2026-12-01', today, 3)).toBeNull();
  });

  it('counts only days it was due', () => {
    // Mondays: 7 and 14 December 2026.
    const weekly = { ...daily, frequency: 'specific_days' as const, days: [1] };
    expect(missedSpell(weekly, null, '2026-12-01', today, 2)).toEqual({
      since: '2026-12-07',
      days: 2,
    });
    expect(missedSpell(weekly, null, '2026-12-01', today, 3)).toBeNull();
  });

  it('says nothing about people who never check doses off', () => {
    expect(missedSpell(daily, null, null, today, 2)).toBeNull();
    // A medicine they never checked off counts from their first check-in.
    expect(missedSpell(daily, null, '2026-12-13', today, 3)).toEqual({
      since: '2026-12-13',
      days: 3,
    });
  });

  it('leaves out spells from over a month ago, and medicines taken as needed', () => {
    const old = { ...daily, startDate: '2026-01-01' };
    expect(missedSpell(old, '2026-10-01', '2026-01-01', today, 3)).toBeNull();
    const asNeeded = { ...daily, frequency: 'as_needed' as const };
    expect(missedSpell(asNeeded, null, '2026-12-01', today, 2)).toBeNull();
  });
});

describe('alertRuleSchema', () => {
  it('keeps thresholds to what the measure can read', () => {
    const ok = (rule: object) => alertRuleSchema.safeParse(rule).success;
    expect(ok(bp(1))).toBe(true);
    expect(ok({ ...bp(1), threshold: 160.5 })).toBe(false);
    expect(ok({ ...bp(1), measure: 'temperature', threshold: 101.5 })).toBe(
      true,
    );
    expect(ok({ ...bp(1), measure: 'spo2', threshold: 120 })).toBe(false);
    expect(ok({ ...bp(1), checks: 4 })).toBe(false);
    expect(ok({ kind: 'weight_gain', threshold: 2.1, days: 7 })).toBe(true);
  });
});
