import { adherenceOf, dosesDueOn, type DoseSchedule } from './adherence';

const daily: DoseSchedule = {
  frequency: 'daily',
  timesPerDay: 2,
  days: null,
  startDate: '2026-11-01',
  endDate: null,
  stoppedOn: null,
};
const TODAY = '2026-12-11';
/** Every dose of each day from `from` to `to`, inclusive. */
const all = (from: string, to: string, perDay = 2) => {
  const out: Array<{ dueOn: string; slot: number }> = [];
  for (let d = Date.parse(from); d <= Date.parse(to); d += 86_400_000) {
    const dueOn = new Date(d).toISOString().slice(0, 10);
    for (let slot = 1; slot <= perDay; slot++) out.push({ dueOn, slot });
  }
  return out;
};

describe('dosesDueOn', () => {
  it('follows the schedule, start, end and stop', () => {
    expect(dosesDueOn(daily, '2026-10-31')).toBe(0);
    expect(dosesDueOn(daily, '2026-11-01')).toBe(2);
    expect(dosesDueOn({ ...daily, endDate: '2026-11-05' }, '2026-11-06')).toBe(
      0,
    );
    expect(
      dosesDueOn({ ...daily, stoppedOn: '2026-11-05' }, '2026-11-05'),
    ).toBe(0);
    // 2026-12-07 is a Monday.
    const mwf = {
      ...daily,
      frequency: 'specific_days' as const,
      timesPerDay: 1,
      days: [1, 3, 5],
    };
    expect(dosesDueOn(mwf, '2026-12-07')).toBe(1);
    expect(dosesDueOn(mwf, '2026-12-08')).toBe(0);
    expect(
      dosesDueOn(
        { ...daily, frequency: 'as_needed', timesPerDay: null },
        '2026-12-08',
      ),
    ).toBe(0);
  });
});

describe('adherenceOf', () => {
  it('is everything taken over the last 30 whole days', () => {
    expect(
      adherenceOf(daily, all('2026-11-11', '2026-12-10'), '2026-11-01', TODAY),
    ).toEqual({
      status: 'measured',
      percent: 100,
      taken: 60,
      due: 60,
    });
  });

  it('counts missed doses, and ignores today and doses outside the window', () => {
    const taken = all('2026-11-01', '2026-12-11').filter(
      (d) => !(d.slot === 2 && d.dueOn >= '2026-12-01'),
    );
    expect(adherenceOf(daily, taken, '2026-11-01', TODAY)).toMatchObject({
      percent: 83,
      taken: 50,
      due: 60,
    });
  });

  it('counts only from the first check-in, and from the start', () => {
    expect(
      adherenceOf(daily, all('2026-12-06', '2026-12-10'), '2026-12-06', TODAY),
    ).toMatchObject({
      percent: 100,
      due: 10,
    });
    expect(
      adherenceOf(
        { ...daily, startDate: '2026-12-09' },
        [{ dueOn: '2026-12-09', slot: 1 }],
        '2026-11-01',
        TODAY,
      ),
    ).toMatchObject({ percent: 25, taken: 1, due: 4 });
  });

  it('says why there is no number', () => {
    expect(adherenceOf(daily, [], null, TODAY)).toEqual({
      status: 'no_check_ins',
    });
    expect(
      adherenceOf({ ...daily, startDate: TODAY }, [], '2026-11-01', TODAY),
    ).toEqual({ status: 'too_soon' });
    expect(
      adherenceOf(
        { ...daily, frequency: 'as_needed', timesPerDay: null },
        [],
        '2026-11-01',
        TODAY,
      ),
    ).toEqual({
      status: 'as_needed',
    });
  });

  it('ignores a check-off for a dose that was not due', () => {
    const mwf = {
      ...daily,
      frequency: 'specific_days' as const,
      timesPerDay: 1,
      days: [1],
    };
    // Mondays in the window: Nov 16, 23, 30, Dec 7. One taken on a Tuesday.
    expect(
      adherenceOf(
        mwf,
        [
          { dueOn: '2026-12-07', slot: 1 },
          { dueOn: '2026-12-08', slot: 1 },
        ],
        '2026-11-01',
        TODAY,
      ),
    ).toMatchObject({ taken: 1, due: 4, percent: 25 });
  });
});
