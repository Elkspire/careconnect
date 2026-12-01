import type { AuditCategory } from "@careconnect/shared-types";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

export interface AuditTrailEntry {
  id: string;
  createdAt: string;
  actorUserId: string | null;
  actorRole: string;
  actorName: string | null;
  action: "view" | "create" | "update" | "delete" | "export";
  resourceType: string;
  patientId: string | null;
  patientName: string | null;
  metadata: Record<string, unknown>;
  /** Masked by the API: 39.40.x.x. */
  ip: string | null;
  userAgent: string | null;
}

export interface AuditTrailFilters {
  category?: AuditCategory;
  actorUserId?: string;
  from?: string;
  to?: string;
  before?: string;
}

/** The owner's audit trail for a branch, newest first, 50 at a time. */
export async function listAuditTrail(
  clinicId: string,
  filters: AuditTrailFilters,
): Promise<{ entries: AuditTrailEntry[]; nextBefore: string | null }> {
  const query = new URLSearchParams(
    Object.entries(filters).filter((entry): entry is [string, string] => !!entry[1]),
  );
  const res = await authedFetch(`/clinics/${clinicId}/audit-log${query.size ? `?${query}` : ""}`);
  return parseJsonOrThrow(res, "List audit trail");
}
