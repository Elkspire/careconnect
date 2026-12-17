"use server";

import { type OpenedVisitSummary, openVisitSummary } from "@/lib/api/visit-summaries";

/** An action, not a ?year= in the address, so the year isn't left in the browser's history. */
export async function openVisitSummaryAction(token: string, birthYear: number): Promise<OpenedVisitSummary> {
  return openVisitSummary(token, birthYear);
}
