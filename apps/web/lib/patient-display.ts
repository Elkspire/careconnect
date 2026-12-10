import type { PatientAcuity, PatientStatus } from "@careconnect/shared-types";
import type { BadgeTone } from "@/components/ui/badge";

export const ACUITY_TONE: Record<PatientAcuity, BadgeTone> = {
  high: "red",
  medium: "orange",
  low: "green",
};

export const STATUS_TONE: Record<PatientStatus, BadgeTone> = {
  current: "teal",
  new: "blue",
  discharged: "gray",
};

/** Whole years from a YYYY-MM-DD date of birth, in Pakistan time. */
export function ageInYears(dob: string | null, now = new Date()): number | null {
  if (!dob) return null;
  const [y, m, d] = dob.split("-").map(Number);
  const today = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Karachi" }));
  let age = today.getFullYear() - y!;
  if (today.getMonth() + 1 < m! || (today.getMonth() + 1 === m && today.getDate() < d!)) age--;
  return age >= 0 ? age : null;
}

/** Under-18s have a B-Form rather than a CNIC; without a date of birth, either. */
export function nationalIdKind(dob: string | null): "cnic" | "bForm" | "either" {
  const age = ageInYears(dob);
  if (age === null) return "either";
  return age < 18 ? "bForm" : "cnic";
}

/** Vitals older than this are flagged by the patients list's data check. */
export const STALE_VITALS_DAYS = 90;

/** Has vitals, but the latest are more than STALE_VITALS_DAYS old. */
export function isStaleVitals(p: { vitalsRecordedAt: string | null }, now = Date.now()): boolean {
  return !!p.vitalsRecordedAt && now - new Date(p.vitalsRecordedAt).getTime() > STALE_VITALS_DAYS * 86_400_000;
}

/** Whole days since a time. */
export function daysSince(iso: string, now = Date.now()): number {
  return Math.floor((now - new Date(iso).getTime()) / 86_400_000);
}

/** Whether a time is still ahead (a booked appointment that hasn't happened). */
export function isUpcoming(iso: string, now = Date.now()): boolean {
  return new Date(iso).getTime() >= now;
}
