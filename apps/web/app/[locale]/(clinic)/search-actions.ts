"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { patientListQuerySchema, savePatientSearchSchema } from "@careconnect/validation";
import { ApiError } from "@/lib/api/authedFetch";
import { listClinicPatients } from "@/lib/api/clinic";
import { deletePatientSearch, savePatientSearch } from "@/lib/api/patient-searches";
import type { FormResult } from "@/lib/form-result";

export interface GlobalSearchHit {
  patientId: string;
  familyMemberId: string | null;
  fullName: string;
  guardianFullName: string | null;
  mrn: string;
  status: string;
}

/**
 * The top bar's search: patients this person may see whose name, MRN, CNIC,
 * phone or email matches (the Patients list's own search, so a junior doctor
 * finds only their assigned patients).
 */
export async function globalSearchAction(clinicId: string, query: string): Promise<GlobalSearchHit[]> {
  const q = query.trim().slice(0, 100);
  if (q.length < 2) return [];
  const rows = await listClinicPatients(clinicId, { q });
  return rows.slice(0, 6).map((p) => ({
    patientId: p.patientId,
    familyMemberId: p.familyMemberId,
    fullName: p.fullName,
    guardianFullName: p.guardianFullName,
    mrn: p.mrn,
    status: p.status,
  }));
}

/** Saves the Patients page's current filters (the address's query string) under a name. */
export async function savePatientSearchAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  search: string,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic.patientSearch");
  const raw = Object.fromEntries(new URLSearchParams(search));
  delete raw.panel;
  delete raw.adv;
  const query = patientListQuerySchema.safeParse(raw);
  const parsed = savePatientSearchSchema.safeParse({
    name: String(formData.get("name") ?? "").trim(),
    query: query.success ? query.data : {},
  });
  if (!parsed.success) {
    const nameIssue = parsed.error.issues.some((i) => i.path[0] === "name");
    return { status: "error", message: t(nameIssue ? "errors.name" : "errors.empty") };
  }
  try {
    await savePatientSearch(clinicId, parsed.data);
  } catch (err) {
    if (err instanceof ApiError && err.code === "too_many_saved_searches") {
      return { status: "error", message: t("errors.tooMany") };
    }
    throw err;
  }
  revalidatePath(`/${locale}/clinic/${clinicSlug}/patients`);
  revalidatePath(`/${locale}/desk/${clinicSlug}/patients`);
  return { status: "success", message: t("saved") };
}

export async function deletePatientSearchAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  searchId: string,
): Promise<void> {
  try {
    await deletePatientSearch(clinicId, searchId);
  } catch (err) {
    // Already gone (another tab): nothing to do.
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
  revalidatePath(`/${locale}/clinic/${clinicSlug}/patients`);
  revalidatePath(`/${locale}/desk/${clinicSlug}/patients`);
}
