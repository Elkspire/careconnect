import { addDays, dosesDueOn, type DoseSchedule } from './adherence';

/** Running low from this many days before the first dose there's nothing for. */
export const LOW_SUPPLY_DAYS = 5;
/** Past this, it's "plenty" rather than a date. */
const LOOK_AHEAD_DAYS = 730;

export interface SupplyCount {
  unitsLeft: number;
  unitsPerDose: number;
  countedOn: string;
  dosesLeftThatDay: number;
}

export interface SupplyForecast {
  /** Now, by the schedule. */
  unitsLeft: number;
  unitsPerDose: number;
  countedOn: string;
  status: 'ok' | 'low' | 'out' | 'covers_course';
  /** The first day there isn't enough for; null if there is for the whole course, or years. */
  runsOutOn: string | null;
  daysLeft: number | null;
}

/**
 * What's left of a medicine and when it runs out. Every dose due since the
 * count is taken as taken, checked off or not: a forgotten check-off is far
 * more common than a skipped dose, and being early only means refilling early.
 */
export function forecastSupply(
  schedule: DoseSchedule,
  count: SupplyCount,
  today: string,
  takenToday: number,
): SupplyForecast {
  const stillDueToday = Math.max(0, dosesDueOn(schedule, today) - takenToday);
  let used: number;
  if (count.countedOn >= today) {
    used = Math.max(0, count.dosesLeftThatDay - stillDueToday);
  } else {
    used = count.dosesLeftThatDay + takenToday;
    for (let d = addDays(count.countedOn, 1); d < today; d = addDays(d, 1)) {
      used += dosesDueOn(schedule, d);
    }
  }
  const unitsLeft = Math.max(0, count.unitsLeft - used * count.unitsPerDose);
  const result = {
    unitsLeft,
    unitsPerDose: count.unitsPerDose,
    countedOn: count.countedOn,
  };

  let doses = Math.floor(unitsLeft / count.unitsPerDose);
  for (let days = 0; days <= LOOK_AHEAD_DAYS; days++) {
    const date = addDays(today, days);
    if (schedule.endDate && date > schedule.endDate) {
      return {
        ...result,
        status: 'covers_course',
        runsOutOn: null,
        daysLeft: null,
      };
    }
    const due = days === 0 ? stillDueToday : dosesDueOn(schedule, date);
    if (due > doses) {
      const none = unitsLeft < count.unitsPerDose;
      return {
        ...result,
        status: none ? 'out' : days <= LOW_SUPPLY_DAYS ? 'low' : 'ok',
        runsOutOn: date,
        daysLeft: days,
      };
    }
    doses -= due;
  }
  return { ...result, status: 'ok', runsOutOn: null, daysLeft: null };
}
