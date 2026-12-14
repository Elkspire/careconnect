import {
  isAdultOn,
  outOfRange,
  sameReadings,
  type SavedVitals,
} from './vital-alerts';

const none: SavedVitals = {
  systolicMmhg: null,
  diastolicMmhg: null,
  pulseBpm: null,
  glucoseMgDl: null,
  spo2Percent: null,
  temperatureF: null,
  weightKg: null,
};

describe('outOfRange', () => {
  it('flags an adult reading outside the usual ranges', () => {
    expect(
      outOfRange(
        {
          ...none,
          systolicMmhg: 182,
          diastolicMmhg: 110,
          spo2Percent: 89,
          pulseBpm: 80,
        },
        {},
        true,
      ),
    ).toEqual([
      { measure: 'systolic', value: 182, flag: 'high' },
      { measure: 'diastolic', value: 110, flag: 'high' },
      { measure: 'spo2', value: 89, flag: 'low' },
    ]);
  });

  it('is empty when everything is in range, or nothing was measured', () => {
    expect(
      outOfRange(
        { ...none, systolicMmhg: 120, temperatureF: '98.6' },
        {},
        true,
      ),
    ).toEqual([]);
    expect(outOfRange(none, {}, true)).toEqual([]);
  });

  it("judges by the patient's own targets first", () => {
    const targets = { systolic: { low: null, high: 150 } };
    expect(outOfRange({ ...none, systolicMmhg: 145 }, targets, true)).toEqual(
      [],
    );
    expect(outOfRange({ ...none, systolicMmhg: 155 }, targets, true)).toEqual([
      { measure: 'systolic', value: 155, flag: 'high' },
    ]);
  });

  it('flags only fever and low oxygen for a child without targets', () => {
    expect(
      outOfRange(
        {
          ...none,
          systolicMmhg: 150,
          pulseBpm: 130,
          temperatureF: '101.2',
          spo2Percent: 93,
        },
        {},
        false,
      ),
    ).toEqual([
      { measure: 'spo2', value: 93, flag: 'low' },
      { measure: 'temperature', value: 101.2, flag: 'high' },
    ]);
  });

  it('flags weight only against a target', () => {
    expect(outOfRange({ ...none, weightKg: '140.00' }, {}, true)).toEqual([]);
    expect(
      outOfRange(
        { ...none, weightKg: '140.00' },
        { weight: { low: null, high: 120 } },
        true,
      ),
    ).toEqual([{ measure: 'weight', value: 140, flag: 'high' }]);
  });
});

describe('sameReadings', () => {
  const spo2 = { measure: 'spo2', value: 89, flag: 'low' } as const;
  const bp = { measure: 'systolic', value: 182, flag: 'high' } as const;

  it('ignores key order (as jsonb gives it back) and reading order', () => {
    const fromDb = JSON.parse(
      '{"flag":"low","value":89,"measure":"spo2"}',
    ) as typeof spo2;
    expect(sameReadings([fromDb], [spo2])).toBe(true);
    expect(sameReadings([spo2, bp], [bp, spo2])).toBe(true);
  });

  it('tells a new value, flag or measure apart', () => {
    expect(sameReadings([spo2], [{ ...spo2, value: 88 }])).toBe(false);
    expect(sameReadings([spo2], [spo2, bp])).toBe(false);
    expect(sameReadings([bp], [{ ...bp, flag: 'low' }])).toBe(false);
  });
});

describe('isAdultOn', () => {
  it('turns 18 on the birthday', () => {
    expect(isAdultOn('2008-12-14', '2026-12-13')).toBe(false);
    expect(isAdultOn('2008-12-14', '2026-12-14')).toBe(true);
    expect(isAdultOn('1968-03-04', '2026-12-14')).toBe(true);
  });

  it('counts an unknown age as a child', () => {
    expect(isAdultOn(null, '2026-12-14')).toBe(false);
  });
});
