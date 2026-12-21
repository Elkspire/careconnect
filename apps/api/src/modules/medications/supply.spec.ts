import type { DoseSchedule } from './adherence';
import { forecastSupply, type SupplyCount } from './supply';

const TODAY = '2026-12-21'; // a Monday
const twice: DoseSchedule = {
  frequency: 'daily',
  timesPerDay: 2,
  days: null,
  startDate: '2026-12-01',
  endDate: null,
  stoppedOn: null,
};
const count = (over: Partial<SupplyCount> = {}): SupplyCount => ({
  unitsLeft: 20,
  unitsPerDose: 1,
  countedOn: TODAY,
  dosesLeftThatDay: 2,
  ...over,
});

describe('forecastSupply', () => {
  it('says the first day there is nothing for', () => {
    // 20 tablets, 2 a day from today: through the 30th.
    expect(forecastSupply(twice, count(), TODAY, 0)).toEqual({
      unitsLeft: 20,
      unitsPerDose: 1,
      countedOn: TODAY,
      status: 'ok',
      runsOutOn: '2026-12-31',
      daysLeft: 10,
    });
  });

  it('takes off a dose checked off since the count, and not one from before it', () => {
    expect(forecastSupply(twice, count(), TODAY, 1).unitsLeft).toBe(19);
    // Counted after the morning dose: one still to come that day.
    const after = count({ dosesLeftThatDay: 1 });
    expect(forecastSupply(twice, after, TODAY, 1).unitsLeft).toBe(20);
    // Un-checking the morning one doesn't put a tablet back.
    expect(forecastSupply(twice, after, TODAY, 0).unitsLeft).toBe(20);
  });

  it('takes every dose due on the days since as taken', () => {
    const old = count({ countedOn: '2026-12-18', dosesLeftThatDay: 1 });
    // 1 on the 18th, 2 on the 19th, 2 on the 20th, 1 today.
    expect(forecastSupply(twice, old, TODAY, 1).unitsLeft).toBe(14);
  });

  it('counts half tablets, and a dose there is not enough for as missing', () => {
    const f = forecastSupply(
      twice,
      count({ unitsLeft: 5.5, unitsPerDose: 1.5 }),
      TODAY,
      0,
    );
    // Three whole doses: two today, one tomorrow.
    expect(f).toMatchObject({ status: 'low', daysLeft: 1, unitsLeft: 5.5 });
  });

  it('is low from five days before', () => {
    const days = (n: number) =>
      forecastSupply(twice, count({ unitsLeft: n * 2 }), TODAY, 0).status;
    expect([days(6), days(5), days(1), days(0)]).toEqual([
      'ok',
      'low',
      'low',
      'out',
    ]);
  });

  it('never goes below none', () => {
    const f = forecastSupply(
      twice,
      count({ unitsLeft: 3, countedOn: '2026-12-10' }),
      TODAY,
      0,
    );
    expect(f).toMatchObject({ unitsLeft: 0, status: 'out', daysLeft: 0 });
  });

  it('is fine when the course ends first', () => {
    const course = { ...twice, endDate: '2026-12-23' };
    expect(
      forecastSupply(course, count({ unitsLeft: 6 }), TODAY, 0),
    ).toMatchObject({ status: 'covers_course', runsOutOn: null });
    expect(
      forecastSupply(course, count({ unitsLeft: 5 }), TODAY, 0),
    ).toMatchObject({ status: 'low', runsOutOn: '2026-12-23' });
  });

  it('skips the days it is not due', () => {
    const fridays: DoseSchedule = {
      ...twice,
      frequency: 'specific_days',
      timesPerDay: 1,
      days: [5],
    };
    expect(
      forecastSupply(
        fridays,
        count({ unitsLeft: 1, dosesLeftThatDay: 0 }),
        TODAY,
        0,
      ),
    ).toMatchObject({ status: 'ok', runsOutOn: '2027-01-01', daysLeft: 11 });
  });
});
