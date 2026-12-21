import type { LabAnalyte } from "@careconnect/shared-types";
import type { LabFlag, SaveLabReportInput } from "@careconnect/validation";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

export interface LabResult {
  id: string;
  /** The heading it's under on the printout. */
  section: string | null;
  /** One the app can explain in plain words. */
  analyte: LabAnalyte | null;
  name: string;
  value: string;
  unit: string | null;
  refLow: number | null;
  refHigh: number | null;
  refText: string | null;
  abnormal: boolean;
  /** Against the report's own range; null when it can't be told. */
  flag: LabFlag | null;
}

export type LabReportStatus = "review" | "normal" | "unknown";

/** One in the patient's list: whose, and whether anything needs a look. */
export interface LabReportSummary {
  id: string;
  familyMemberId: string | null;
  forName: string;
  practiceName: string;
  testName: string;
  labName: string | null;
  reportedOn: string;
  addedByName: string | null;
  status: LabReportStatus;
  resultCount: number;
  outsideCount: number;
}

export interface LabReport extends Omit<LabReportSummary, "resultCount" | "outsideCount"> {
  /** From the clinic to the patient. */
  note: string | null;
  results: LabResult[];
}

export async function listMyLabReports(): Promise<LabReportSummary[]> {
  const res = await authedFetch("/patients/me/lab-reports");
  return parseJsonOrThrow(res, "List lab reports");
}

/** Null if it isn't theirs, or is gone. */
export async function getMyLabReport(reportId: string): Promise<LabReport | null> {
  const res = await authedFetch(`/patients/me/lab-reports/${encodeURIComponent(reportId)}`);
  // 400: not an id at all.
  if (res.status === 404 || res.status === 400) return null;
  return parseJsonOrThrow(res, "Get lab report");
}

/** As the clinic sees it, on the record's Labs tab. */
export type ClinicLabReport = Omit<LabReport, "familyMemberId" | "forName" | "practiceName">;

const recordPath = (clinicId: string, patientId: string, familyMemberId?: string) =>
  `/clinics/${clinicId}/patients/${patientId}${familyMemberId ? `/family/${familyMemberId}` : ""}/lab-reports`;

/** viewRecords; audited as a view. Newest first. */
export async function listLabReports(
  clinicId: string,
  patientId: string,
  familyMemberId?: string,
): Promise<ClinicLabReport[]> {
  const res = await authedFetch(recordPath(clinicId, patientId, familyMemberId));
  return parseJsonOrThrow(res, "List lab reports");
}

/** editRecords; audited. Adds one, or replaces `reportId`. */
export async function saveLabReport(
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  reportId: string | undefined,
  input: SaveLabReportInput,
): Promise<{ id: string }> {
  const path = recordPath(clinicId, patientId, familyMemberId);
  const res = await authedFetch(reportId ? `${path}/${reportId}` : path, {
    method: reportId ? "PUT" : "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Save lab report");
}

/** editRecords; audited. */
export async function deleteLabReport(
  clinicId: string,
  patientId: string,
  familyMemberId: string | undefined,
  reportId: string,
): Promise<{ id: string }> {
  const res = await authedFetch(`${recordPath(clinicId, patientId, familyMemberId)}/${reportId}`, { method: "DELETE" });
  return parseJsonOrThrow(res, "Delete lab report");
}
