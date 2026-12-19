import type { PatientListQuery, SavePatientSearchInput } from "@careconnect/validation";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

/** A Patients-page search someone saved for themselves at this branch. */
export interface SavedPatientSearch {
  id: string;
  name: string;
  query: PatientListQuery;
  createdAt: string;
}

export async function listSavedPatientSearches(clinicId: string): Promise<SavedPatientSearch[]> {
  const res = await authedFetch(`/clinics/${clinicId}/patient-searches`);
  return parseJsonOrThrow(res, "List saved patient searches");
}

export async function savePatientSearch(clinicId: string, input: SavePatientSearchInput): Promise<{ id: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/patient-searches`, { method: "POST", body: JSON.stringify(input) });
  return parseJsonOrThrow(res, "Save patient search");
}

export async function deletePatientSearch(clinicId: string, searchId: string): Promise<{ id: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/patient-searches/${searchId}`, { method: "DELETE" });
  return parseJsonOrThrow(res, "Delete patient search");
}
