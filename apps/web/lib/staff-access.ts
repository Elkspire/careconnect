import type { ClinicStaffRole, StaffPermissionKey } from "@careconnect/shared-types";
import type { MeResponse } from "./api/me";

type StaffRow = MeResponse["clinicStaff"][number];

/**
 * Whether this staff member holds a permission at this branch (their role's
 * ceiling minus what the owner revoked, as /me reports it). Pages use it to
 * decide what to show; the API enforces the same thing on every call.
 */
export function can(staff: Pick<StaffRow, "permissions">, permission: StaffPermissionKey): boolean {
  return staff.permissions.includes(permission);
}

/** Roles held by practitioners: they have their own verification and can treat patients. */
export const PRACTITIONER_ROLES: readonly ClinicStaffRole[] = ["owner", "doctor", "junior_doctor"];

/**
 * Where a staff member starts at a branch: the day's queue if they run the
 * schedule, otherwise the patient list, otherwise the desk's Billing screen
 * (billing staff), otherwise notifications.
 */
export function staffHome(staff: Pick<StaffRow, "clinicSlug" | "permissions">): string {
  const base = `/clinic/${staff.clinicSlug}`;
  if (can(staff, "manageSchedule")) return `${base}/today`;
  if (can(staff, "viewRecords")) return `${base}/patients`;
  if (can(staff, "billingPayments")) return `/desk/${staff.clinicSlug}/billing`;
  return `${base}/notifications`;
}
