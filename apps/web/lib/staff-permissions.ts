/**
 * The shared permission vocabulary, for the Staff page's components. The
 * data — and the server-side enforcement it mirrors — lives in
 * packages/shared-types (ROLE_PERMISSION_CEILING) and apps/api's
 * ClinicRoleGuard.
 */
import {
  ASSIGNABLE_STAFF_ROLES,
  ROLE_PERMISSION_CEILING,
  ROLE_PERMISSION_OFF_BY_DEFAULT,
  STAFF_PERMISSION_KEY,
  type AssignableStaffRole,
  type ClinicStaffRole,
  type StaffPermissionKey,
} from "@careconnect/shared-types";

export const STAFF_PERMISSION_KEYS = STAFF_PERMISSION_KEY;
export const ASSIGNABLE_ROLES = ASSIGNABLE_STAFF_ROLES;
export type { AssignableStaffRole, StaffPermissionKey };

/**
 * Permissions for features that aren't built yet. They're part of each
 * role from the start, but nothing uses them, so the Staff page says so.
 */
export const NOT_LIVE_YET: ReadonlySet<StaffPermissionKey> = new Set([
  "signWithoutCosign",
  "acceptAppointmentRequests",
  "messagePatients",
  "billingPayments",
  "runCampaigns",
  "exportData",
]);

/** What a role starts with: "on", "off" (allowed, but off until switched on) or "none". */
export function defaultPermission(
  role: ClinicStaffRole,
  key: StaffPermissionKey,
): "on" | "off" | "none" {
  if (role === "owner") return "on";
  if (!ROLE_PERMISSION_CEILING[role].includes(key)) return "none";
  return ROLE_PERMISSION_OFF_BY_DEFAULT[role]?.includes(key) ? "off" : "on";
}

/** The revoked list a new staff member gets unless the owner changes it. */
export function defaultDenied(role: AssignableStaffRole): StaffPermissionKey[] {
  return [...(ROLE_PERMISSION_OFF_BY_DEFAULT[role] ?? [])];
}

/** How a member's settings differ from their role's defaults. */
export function differencesFromDefault(
  role: ClinicStaffRole,
  revoked: readonly string[],
): { turnedOff: StaffPermissionKey[]; turnedOn: StaffPermissionKey[] } {
  if (role === "owner") return { turnedOff: [], turnedOn: [] };
  const offByDefault = defaultDenied(role);
  return {
    turnedOff: ROLE_PERMISSION_CEILING[role].filter((p) => revoked.includes(p) && !offByDefault.includes(p)),
    turnedOn: offByDefault.filter((p) => !revoked.includes(p)),
  };
}
