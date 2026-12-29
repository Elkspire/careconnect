import { ReminderService } from './reminder.service';

describe('ReminderService.inLateWindow', () => {
  // Pakistan is UTC+5 all year: 13:30 UTC is 18:30 there.
  it.each([
    ['13:00 UTC, the evening run itself', '2026-12-29T13:00:00Z', false],
    [
      '13:29 UTC, just before the catch-up starts',
      '2026-12-29T13:29:00Z',
      false,
    ],
    ['13:30 UTC, when it starts', '2026-12-29T13:30:00Z', true],
    ['18:59 UTC, just before midnight there', '2026-12-29T18:59:00Z', true],
    [
      '19:00 UTC, midnight there: tomorrow has moved on',
      '2026-12-29T19:00:00Z',
      false,
    ],
    ['10:00 UTC, mid-afternoon there', '2026-12-29T10:00:00Z', false],
  ])('%s → %p', (_name, at, expected) => {
    expect(ReminderService.inLateWindow(new Date(at))).toBe(expected);
  });
});
