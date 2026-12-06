import {
  computeAvailableSlots,
  quietUntil,
  type WeeklyTimings,
} from './availability';

// 2030-01-07 is a Monday. Clinic time is Asia/Karachi (UTC+5), so 09:00 there
// is 04:00 UTC.
const MON = '2030-01-07';
const TUE = '2030-01-08';
const BEFORE_ALL = new Date('2029-12-31T00:00:00Z');

const at = (date: string, hhmm: string) =>
  new Date(`${date}T${hhmm}:00+05:00`).toISOString();

function slots(
  overrides: Partial<Parameters<typeof computeAvailableSlots>[0]> = {},
) {
  return computeAvailableSlots({
    timings: { mon: [{ start: '09:00', end: '10:00' }] },
    slotLengthMinutes: 20,
    dailyPatientCap: null,
    fromDate: MON,
    toDate: MON,
    busyRanges: [],
    leaveRanges: [],
    now: BEFORE_ALL,
    ...overrides,
  });
}

const starts = (days: ReturnType<typeof slots>) =>
  days.flatMap((d) => d.slots.map((s) => s.start));

describe('computeAvailableSlots', () => {
  describe('visit types, breaks and blocks', () => {
    const day = { mon: [{ start: '12:00', end: '15:00' }] };

    it('skips a weekly break and starts again when it ends', () => {
      const result = slots({
        timings: day,
        slotLengthMinutes: 30,
        breaks: [{ days: ['mon'], start: '13:00', end: '14:00' }],
      });
      expect(starts(result)).toEqual([
        at(MON, '12:00'),
        at(MON, '12:30'),
        at(MON, '14:00'),
        at(MON, '14:30'),
      ]);
    });

    it('a break on other days leaves this one alone', () => {
      const result = slots({
        timings: day,
        slotLengthMinutes: 60,
        breaks: [{ days: ['fri'], start: '13:00', end: '14:00' }],
      });
      expect(starts(result)).toHaveLength(3);
    });

    it('a break that is not on the slot grid still clears every slot it touches', () => {
      const result = slots({
        timings: day,
        slotLengthMinutes: 30,
        breaks: [{ days: ['mon'], start: '13:15', end: '13:45' }],
      });
      expect(starts(result)).toEqual([
        at(MON, '12:00'),
        at(MON, '12:30'),
        at(MON, '13:45'),
        at(MON, '14:15'),
      ]);
    });

    it('a one-off block removes its slots, and the next starts at its end', () => {
      const result = slots({
        timings: day,
        slotLengthMinutes: 30,
        blockedRanges: [
          {
            start: new Date(at(MON, '12:30')),
            end: new Date(at(MON, '14:00')),
          },
        ],
      });
      expect(starts(result)).toEqual([
        at(MON, '12:00'),
        at(MON, '14:00'),
        at(MON, '14:30'),
      ]);
    });

    it('a block running over several days empties the days in between', () => {
      const result = slots({
        timings: { mon: day.mon, tue: day.mon },
        fromDate: MON,
        toDate: TUE,
        slotLengthMinutes: 60,
        blockedRanges: [
          {
            start: new Date(at(MON, '14:00')),
            end: new Date(at(TUE, '13:00')),
          },
        ],
      });
      expect(starts(result)).toEqual([
        at(MON, '12:00'),
        at(MON, '13:00'),
        at(TUE, '13:00'),
        at(TUE, '14:00'),
      ]);
    });

    it('blocks do not count towards the daily cap; bookings do', () => {
      const result = slots({
        timings: day,
        slotLengthMinutes: 60,
        dailyPatientCap: 1,
        blockedRanges: [
          {
            start: new Date(at(MON, '12:00')),
            end: new Date(at(MON, '13:00')),
          },
        ],
      });
      expect(starts(result)).toEqual([at(MON, '13:00'), at(MON, '14:00')]);
    });

    it('a sitting limited to some visit types only offers those', () => {
      const timings: WeeklyTimings = {
        mon: [
          { start: '09:00', end: '10:00' },
          { start: '17:00', end: '18:00', visitTypes: ['video', 'audio'] },
        ],
      };
      const opts = { timings, slotLengthMinutes: 60 };
      expect(starts(slots({ ...opts, visitType: 'in_clinic' }))).toEqual([
        at(MON, '09:00'),
      ]);
      expect(starts(slots({ ...opts, visitType: 'video' }))).toEqual([
        at(MON, '09:00'),
        at(MON, '17:00'),
      ]);
      expect(starts(slots({ ...opts, visitType: 'home' }))).toEqual([
        at(MON, '09:00'),
      ]);
    });
  });

  it('splits a working range into slots of the configured length', () => {
    expect(slots()).toEqual([
      {
        date: MON,
        slots: [
          { start: at(MON, '09:00'), end: at(MON, '09:20') },
          { start: at(MON, '09:20'), end: at(MON, '09:40') },
          { start: at(MON, '09:40'), end: at(MON, '10:00') },
        ],
      },
    ]);
  });

  it('interprets timings in Pakistan time (UTC+5)', () => {
    expect(starts(slots())[0]).toBe('2030-01-07T04:00:00.000Z');
  });

  it('drops a trailing slot that would run past the end of the range', () => {
    const result = slots({
      timings: { mon: [{ start: '09:00', end: '09:50' }] },
    });
    expect(starts(result)).toEqual([at(MON, '09:00'), at(MON, '09:20')]);
  });

  it('supports several ranges in one day', () => {
    const timings: WeeklyTimings = {
      mon: [
        { start: '09:00', end: '09:20' },
        { start: '17:00', end: '17:20' },
      ],
    };
    expect(starts(slots({ timings }))).toEqual([
      at(MON, '09:00'),
      at(MON, '17:00'),
    ]);
  });

  it('returns an empty day when there are no timings for that weekday', () => {
    expect(slots({ fromDate: TUE, toDate: TUE })).toEqual([
      { date: TUE, slots: [] },
    ]);
  });

  it('returns one entry per day across the range, inclusive', () => {
    const result = slots({
      timings: {
        mon: [{ start: '09:00', end: '09:20' }],
        tue: [{ start: '09:00', end: '09:20' }],
      },
      toDate: TUE,
    });
    expect(result.map((d) => d.date)).toEqual([MON, TUE]);
    expect(starts(result)).toEqual([at(MON, '09:00'), at(TUE, '09:00')]);
  });

  it('rolls over month and year boundaries', () => {
    const result = slots({ fromDate: '2030-12-30', toDate: '2031-01-02' });
    expect(result.map((d) => d.date)).toEqual([
      '2030-12-30',
      '2030-12-31',
      '2031-01-01',
      '2031-01-02',
    ]);
  });

  it('hides slots that have already started', () => {
    const result = slots({ now: new Date(at(MON, '09:20')) });
    expect(starts(result)).toEqual([at(MON, '09:40')]);
  });

  it('hides a slot that overlaps a booking', () => {
    const result = slots({
      busyRanges: [
        { start: new Date(at(MON, '09:20')), end: new Date(at(MON, '09:40')) },
      ],
    });
    expect(starts(result)).toEqual([at(MON, '09:00'), at(MON, '09:40')]);
  });

  it('hides every slot a longer booking overlaps, even partly', () => {
    const result = slots({
      busyRanges: [
        { start: new Date(at(MON, '09:10')), end: new Date(at(MON, '09:30')) },
      ],
    });
    expect(starts(result)).toEqual([at(MON, '09:40')]);
  });

  it('keeps slots that only touch a booking at the edges', () => {
    const result = slots({
      busyRanges: [
        { start: new Date(at(MON, '09:20')), end: new Date(at(MON, '09:40')) },
      ],
    });
    // 09:00-09:20 ends as the booking starts; 09:40-10:00 starts as it ends.
    expect(starts(result)).toEqual([at(MON, '09:00'), at(MON, '09:40')]);
  });

  it('closes the day once the daily patient cap is reached', () => {
    const busy = (hhmm: string) => ({
      start: new Date(at(MON, hhmm)),
      end: new Date(new Date(at(MON, hhmm)).getTime() + 20 * 60_000),
    });
    expect(slots({ dailyPatientCap: 1, busyRanges: [busy('09:00')] })).toEqual([
      { date: MON, slots: [] },
    ]);
    expect(
      starts(slots({ dailyPatientCap: 2, busyRanges: [busy('09:00')] })),
    ).toHaveLength(2);
  });

  it('counts only that day’s bookings towards the cap', () => {
    const result = slots({
      dailyPatientCap: 1,
      toDate: TUE,
      timings: {
        mon: [{ start: '09:00', end: '09:20' }],
        tue: [{ start: '09:00', end: '09:20' }],
      },
      busyRanges: [
        { start: new Date(at(TUE, '09:00')), end: new Date(at(TUE, '09:20')) },
      ],
    });
    expect(result).toEqual([
      {
        date: MON,
        slots: [{ start: at(MON, '09:00'), end: at(MON, '09:20') }],
      },
      { date: TUE, slots: [] },
    ]);
  });

  it('closes days that fall inside a leave range, inclusive at both ends', () => {
    const timings: WeeklyTimings = {
      mon: [{ start: '09:00', end: '09:20' }],
      tue: [{ start: '09:00', end: '09:20' }],
      wed: [{ start: '09:00', end: '09:20' }],
    };
    const result = slots({
      timings,
      toDate: '2030-01-09',
      leaveRanges: [{ startsOn: MON, endsOn: TUE }],
    });
    expect(result.map((d) => d.slots.length)).toEqual([0, 0, 1]);
  });

  // 19:00-24:00 UTC is already the next day in Pakistan.
  it('assigns bookings to the Pakistan calendar day, not the UTC one', () => {
    const timings: WeeklyTimings = {
      mon: [{ start: '00:00', end: '00:40' }],
      tue: [{ start: '00:00', end: '00:40' }],
    };
    const justAfterMidnight = {
      start: new Date('2030-01-07T19:00:00Z'), // Tue 00:00 in Pakistan
      end: new Date('2030-01-07T19:20:00Z'),
    };
    const result = slots({
      timings,
      toDate: TUE,
      dailyPatientCap: 1,
      busyRanges: [justAfterMidnight],
    });
    expect(result.map((d) => d.slots.length)).toEqual([2, 0]);
  });

  it('offers nothing when a range is shorter than one slot', () => {
    expect(
      starts(slots({ timings: { mon: [{ start: '09:00', end: '09:15' }] } })),
    ).toEqual([]);
  });

  it('keeps a slot that fits the range exactly', () => {
    expect(
      starts(slots({ timings: { mon: [{ start: '09:00', end: '09:20' }] } })),
    ).toEqual([at(MON, '09:00')]);
  });

  it('follows the slot length', () => {
    expect(starts(slots({ slotLengthMinutes: 30 }))).toEqual([
      at(MON, '09:00'),
      at(MON, '09:30'),
    ]);
  });

  it('hides every slot under a booking longer than the slot length', () => {
    const result = slots({
      busyRanges: [
        { start: new Date(at(MON, '09:00')), end: new Date(at(MON, '10:00')) },
      ],
    });
    expect(starts(result)).toEqual([]);
  });

  it('applies several leave ranges, including across a month end', () => {
    const result = slots({
      timings: {
        thu: [{ start: '09:00', end: '09:20' }],
        fri: [{ start: '09:00', end: '09:20' }],
        sat: [{ start: '09:00', end: '09:20' }],
      },
      fromDate: '2030-01-31', // Thursday
      toDate: '2030-02-02',
      leaveRanges: [
        { startsOn: '2030-01-30', endsOn: '2030-02-01' },
        { startsOn: '2030-03-01', endsOn: '2030-03-02' },
      ],
    });
    expect(result.map((d) => d.slots.length)).toEqual([0, 0, 1]);
  });

  it('returns nothing when the range is backwards', () => {
    expect(slots({ fromDate: TUE, toDate: MON })).toEqual([]);
  });

  it('copes with the last day a date can hold', () => {
    const result = slots({ fromDate: '9999-12-30', toDate: '9999-12-31' });
    expect(result.map((d) => d.date)).toEqual(['9999-12-30', '9999-12-31']);
  });
});

describe('quietUntil', () => {
  // Clinic time is UTC+5: 23:00 in Pakistan on the 25th is 18:00Z.
  const at = (pk: string) => new Date(`${pk}+05:00`);

  describe('across midnight (22:00–08:00, as Postgres returns it)', () => {
    const until = (pk: string) => quietUntil('22:00:00', '08:00:00', at(pk));

    it.each([
      ['at the start', '2026-11-25T22:00:00', '2026-11-26T08:00:00'],
      ['late evening', '2026-11-25T23:00:00', '2026-11-26T08:00:00'],
      ['just before midnight', '2026-11-25T23:59:59', '2026-11-26T08:00:00'],
      ['just after midnight', '2026-11-26T00:00:00', '2026-11-26T08:00:00'],
      ['early morning', '2026-11-26T07:59:59', '2026-11-26T08:00:00'],
    ])('is quiet %s, until 08:00', (_name, now, end) => {
      expect(until(now)).toEqual(at(end));
    });

    it.each([
      ['at the end', '2026-11-26T08:00:00'],
      ['during the day', '2026-11-26T13:00:00'],
      ['just before the start', '2026-11-25T21:59:59'],
    ])('is not quiet %s', (_name, now) => {
      expect(until(now)).toBeNull();
    });
  });

  describe('within one day (13:00–14:00)', () => {
    const until = (pk: string) => quietUntil('13:00', '14:00', at(pk));

    it('is quiet inside, until 14:00 the same day', () => {
      expect(until('2026-11-26T13:30:00')).toEqual(at('2026-11-26T14:00:00'));
    });

    it.each([
      '2026-11-26T12:59:00',
      '2026-11-26T14:00:00',
      '2026-11-26T23:00:00',
    ])('is not quiet at %s', (now) => expect(until(now)).toBeNull());
  });

  it.each([
    ['no quiet hours', null, null],
    ['only a start', '22:00', null],
    ['only an end', null, '08:00'],
    ['start equal to end', '22:00', '22:00'],
  ])('is never quiet with %s', (_name, start, end) => {
    expect(quietUntil(start, end, at('2026-11-25T23:00:00'))).toBeNull();
  });
});
