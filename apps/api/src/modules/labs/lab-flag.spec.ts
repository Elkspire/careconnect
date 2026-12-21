import { labFlag, labReportStatus } from '@careconnect/validation';

describe('labFlag', () => {
  it.each([
    ['142', undefined, 100, 'high'],
    ['100', undefined, 100, 'normal'],
    ['11.4', 11.5, 15.5, 'low'],
    ['11.5', 11.5, 15.5, 'normal'],
    ['48', 40, undefined, 'normal'],
    ['310,000', 150000, 450000, 'normal'],
    ['0', 0, 5, 'normal'],
  ])('%s against %p to %p is %s', (value, refLow, refHigh, flag) => {
    expect(labFlag({ value, refLow, refHigh })).toBe(flag);
  });

  it('says nothing about what it can’t compare', () => {
    expect(labFlag({ value: '142' })).toBeNull();
    expect(labFlag({ value: '<5', refHigh: 10 })).toBeNull();
    expect(labFlag({ value: 'Negative', refLow: 1 })).toBeNull();
    // Not a thousands separator: could be a decimal comma.
    expect(labFlag({ value: '1,5', refHigh: 10 })).toBeNull();
  });

  it('goes by the staff’s tick only where numbers can’t settle it', () => {
    expect(labFlag({ value: 'Positive', abnormal: true })).toBe('abnormal');
    expect(labFlag({ value: '50', refHigh: 100, abnormal: true })).toBe(
      'normal',
    );
  });
});

describe('labReportStatus', () => {
  it('is normal only when every value is known to be', () => {
    expect(labReportStatus(['normal', 'normal'])).toBe('normal');
    expect(labReportStatus(['normal', null])).toBe('unknown');
    expect(labReportStatus(['normal', null, 'low'])).toBe('review');
    expect(labReportStatus([])).toBe('unknown');
  });
});
