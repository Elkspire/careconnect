import type { TodayAppointment } from "@/lib/api/clinic";

/** Checked in and not yet with the doctor. */
export const isWaiting = (a: Pick<TodayAppointment, "visitStage">): boolean =>
  a.visitStage === "waiting" || a.visitStage === "vitals" || a.visitStage === "ready";

/** The average minutes they've been at the step they're on; null when nobody is waiting. */
export function averageWaitMinutes(
  waiting: ReadonlyArray<Pick<TodayAppointment, "stageChangedAt">>,
  now = Date.now(),
): number | null {
  const waits = waiting.flatMap((a) => (a.stageChangedAt ? [now - Date.parse(a.stageChangedAt)] : []));
  if (waits.length === 0) return null;
  return Math.max(0, Math.round(waits.reduce((sum, ms) => sum + ms, 0) / waits.length / 60_000));
}
