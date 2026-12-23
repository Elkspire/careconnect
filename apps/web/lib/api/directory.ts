import type { DirectorySearchQuery } from "@careconnect/validation";
import { apiFetch } from "./config";
import type { VisitType } from "@careconnect/shared-types";

export interface DirectoryListing {
  practitionerId: string;
  practitionerSlug: string;
  fullName: string;
  gender: string | null;
  practitionerType: string;
  verificationStatus: string;
  languages: string[];
  averageRating: number | null;
  reviewCount: number;
  specialties: Array<{ id: string; nameEn: string; nameUr: string | null; slug: string }>;
  clinic: { id: string; slug: string; name: string; city: string; area: string };
  consultationFee: string;
  /** Null when they don't offer video there. */
  videoFee: string | null;
  /** Sehat Card pays towards a consultation there. */
  acceptsSehatCard: boolean;
  slotLengthMinutes: number;
}

export interface DirectorySearchResult {
  results: DirectoryListing[];
  page: number;
  pageSize: number;
  total: number;
}

export interface PractitionerProfile {
  id: string;
  slug: string;
  fullName: string;
  gender: string | null;
  practitionerType: string;
  verificationStatus: string;
  bio: string | null;
  languages: string[];
  averageRating: number | null;
  reviewCount: number;
  specialties: Array<{ id: string; nameEn: string; nameUr: string | null; slug: string }>;
  clinics: Array<{
    id: string;
    slug: string;
    name: string;
    city: string;
    area: string;
    address: string;
    phone: string | null;
    /** The lowest fee offered here. */
    consultationFee: string;
    slotLengthMinutes: number;
    /** What can be booked here, each at its own fee. */
    visitTypes: Array<{ visitType: VisitType; fee: number; prepay?: boolean }>;
  }>;
}

function toSearchParams(query: Partial<DirectorySearchQuery>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== "") {
      params.set(key, String(value));
    }
  }
  return params;
}

// Directory listings change infrequently — revalidated periodically rather
// than on every request, per the plan's ISR strategy for public pages.
const DIRECTORY_REVALIDATE_SECONDS = 60;

/** Cached doctor profiles; saving working hours expires them (fees, visit types). */
export const PRACTITIONER_PROFILE_TAG = "practitioner-profiles";

export async function searchPractitioners(
  query: Partial<DirectorySearchQuery> & { city: string },
): Promise<DirectorySearchResult> {
  const params = toSearchParams(query);
  const res = await apiFetch(`/directory/practitioners?${params.toString()}`, {
    next: { revalidate: DIRECTORY_REVALIDATE_SECONDS },
  });
  if (!res.ok) {
    throw new Error(`Directory search failed: ${res.status}`);
  }
  return res.json();
}

export async function getPractitionerProfile(slug: string): Promise<PractitionerProfile | null> {
  const res = await apiFetch(`/directory/practitioners/${slug}`, {
    next: { revalidate: DIRECTORY_REVALIDATE_SECONDS, tags: [PRACTITIONER_PROFILE_TAG] },
  });
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`Practitioner profile fetch failed: ${res.status}`);
  }
  const profile = (await res.json()) as PractitionerProfile;
  // A profile cached from before visit types (up to a minute after a
  // deploy) has none: then it's in-clinic only, at the one fee.
  for (const clinic of profile.clinics) {
    clinic.visitTypes ??= [{ visitType: "in_clinic", fee: Number(clinic.consultationFee) }];
  }
  return profile;
}
