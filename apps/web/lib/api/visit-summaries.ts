import type { DiagnosisCode } from "@careconnect/validation";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";
import type { PrescriptionItem } from "./clinical";
import { apiFetch } from "./config";

/** What the patient reads about a visit. */
export interface VisitSummary {
  patientFullName: string;
  scheduledStart: string;
  practitionerName: string;
  practitionerSlug: string;
  clinicName: string;
  clinicSlug: string;
  clinicPhone: string | null;
  diagnosis: string | null;
  diagnosisCodes: DiagnosisCode[];
  medicines: PrescriptionItem[];
  /** The prescription changed and is waiting for a co-sign. */
  medicinesPending: boolean;
  advice: string | null;
  /** YYYY-MM-DD */
  followUpOn: string | null;
}

/** The signed-in patient's own copy, or null if none was sent. */
export async function getMyVisitSummary(appointmentId: string): Promise<VisitSummary | null> {
  const res = await authedFetch(`/visit-summaries/${appointmentId}`);
  if (res.status === 404 || res.status === 400) return null;
  return parseJsonOrThrow(res, "Get visit summary");
}

export type OpenedVisitSummary =
  | { status: "open"; summary: VisitSummary }
  /** They need to say which year the patient was born. */
  | { status: "birth_year" | "locked"; clinicName: string }
  | { status: "wrong_year"; clinicName: string; attemptsLeft: number }
  | { status: "invalid" };

/** No session: the link in the patient's email, SMS or WhatsApp message. */
export async function openVisitSummary(token: string, birthYear?: number): Promise<OpenedVisitSummary> {
  const res = await apiFetch("/visit-summaries/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, birthYear }),
    cache: "no-store",
  });
  if (res.status === 404 || res.status === 400) return { status: "invalid" };
  return parseJsonOrThrow(res, "Open visit summary");
}
