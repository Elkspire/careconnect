import {
  VITAL_FIELDS,
  type AlertRuleHit,
  type AlertRuleInput,
  type VitalMeasure,
} from '@careconnect/validation';
import {
  addDays,
  dosesDueOn,
  type DoseSchedule,
} from '../medications/adherence';
import type { SavedVitals } from './vital-alerts';

/** A vitals check and the clinic-local day it was taken. */
export type DatedVitals = SavedVitals & { day: string };

const valueOf = (check: SavedVitals, measure: VitalMeasure) => {
  const raw = check[VITAL_FIELDS[measure]];
  return raw === null ? null : Number(raw);
};

/**
 * The practice's rules this check meets, given the person's earlier ones
 * (newest first). Only what this check measured counts: a rule isn't met
 * again by a check that left the measure out.
 */
export function ruleHits(
  rules: AlertRuleInput[],
  current: DatedVitals,
  earlier: DatedVitals[],
  adult: boolean,
): AlertRuleHit[] {
  return rules.flatMap((rule): AlertRuleHit[] => {
    if (rule.kind === 'reading') {
      const { measure, direction, threshold, checks, adultsOnly } = rule;
      const value = valueOf(current, measure);
      if (value === null || (adultsOnly && !adult)) return [];
      const run = [current, ...earlier]
        .map((check) => valueOf(check, measure))
        .filter((v) => v !== null)
        .slice(0, checks);
      const met =
        run.length === checks &&
        run.every((v) =>
          direction === 'above' ? v > threshold : v < threshold,
        );
      return met
        ? [{ kind: 'reading', measure, value, direction, threshold, checks }]
        : [];
    }
    if (rule.kind === 'weight_gain') {
      const value = valueOf(current, 'weight');
      const from = addDays(current.day, -rule.days);
      const weights = earlier
        .filter((check) => check.day >= from)
        .map((check) => valueOf(check, 'weight'))
        .filter((v) => v !== null);
      if (value === null || weights.length === 0) return [];
      const gain = Math.round((value - Math.min(...weights)) * 10) / 10;
      return gain >= rule.threshold
        ? [
            {
              kind: 'weight_gain',
              value,
              gain,
              threshold: rule.threshold,
              days: rule.days,
            },
          ]
        : [];
    }
    // Missed doses come from the patient's check-ins, not from a vitals check.
    return [];
  });
}

/** Whether two alerts name the same rules met, with the same numbers. */
export function sameHits(a: AlertRuleHit[], b: AlertRuleHit[]): boolean {
  // Not JSON of the whole: jsonb gives keys back in its own order.
  const key = (hits: AlertRuleHit[]) =>
    hits
      .map((hit) => JSON.stringify(Object.entries(hit).sort()))
      .sort()
      .join();
  return key(a) === key(b);
}

/** How far back a spell without a medicine can have begun and still be news. */
const OLDEST_SPELL_DAYS = 30;

/**
 * The spell of due days with nothing checked off up to yesterday, if it is
 * at least `days` long. A day counts as taken if any of its doses were.
 * Nothing is judged before the person first checked anything off: until
 * then a missing check-in says nothing.
 */
export function missedSpell(
  medicine: DoseSchedule,
  lastTakenOn: string | null,
  firstCheckIn: string | null,
  today: string,
  days: number,
): { since: string; days: number } | null {
  if (!firstCheckIn) return null;
  const from = [
    medicine.startDate,
    firstCheckIn,
    lastTakenOn ? addDays(lastTakenOn, 1) : '',
  ]
    .sort()
    .at(-1)!;
  // People who stopped checking in long ago aren't an alert every night.
  if (from < addDays(today, -OLDEST_SPELL_DAYS)) return null;
  let since: string | null = null;
  let missed = 0;
  for (let day = from; day < today; day = addDays(day, 1)) {
    if (!dosesDueOn(medicine, day)) continue;
    since ??= day;
    missed += 1;
  }
  return since && missed >= days ? { since, days: missed } : null;
}
