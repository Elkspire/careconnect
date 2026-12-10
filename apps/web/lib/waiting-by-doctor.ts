import type { TodayAppointment } from "./api/clinic";

/** How many checked-in patients each doctor still has to see, for the check-in wizard. */
export function waitingByDoctor(appointments: TodayAppointment[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const a of appointments) {
    if (a.status === "checked_in" && (a.visitStage === "waiting" || a.visitStage === "vitals" || a.visitStage === "ready")) {
      counts[a.practitionerId] = (counts[a.practitionerId] ?? 0) + 1;
    }
  }
  return counts;
}
