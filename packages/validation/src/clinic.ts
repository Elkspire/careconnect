import { z } from "zod";
import {
  AUDIT_CATEGORY,
  CLINIC_STAFF_ROLE,
  ROLE_PERMISSION_CEILING,
  STAFF_PERMISSION_KEY,
  type AssignableStaffRole,
} from "@careconnect/shared-types";
import { emailSchema } from "./auth";

export const inviteStaffSchema = z
  .object({
    clinicId: z.string().uuid(),
    // Email is the sign-in, so it's also how the person invited is found
    // (or their account created).
    email: emailSchema,
    fullName: z.string().min(1).max(120),
    role: z.enum(CLINIC_STAFF_ROLE).refine((r) => r !== "owner", {
      message: "Cannot invite a second owner; owner is set at clinic creation",
    }),
    // Permissions the owner has toggled off for this staff member,
    // narrowing them below their role's ceiling — never widening it (see
    // ROLE_PERMISSION_CEILING). Left out, the role's defaults apply: its
    // ceiling minus ROLE_PERMISSION_OFF_BY_DEFAULT.
    deniedPermissions: z.array(z.enum(STAFF_PERMISSION_KEY)).optional(),
  })
  .refine(
    (input) => {
      const ceiling = ROLE_PERMISSION_CEILING[input.role as AssignableStaffRole] ?? [];
      return (input.deniedPermissions ?? []).every((p) => ceiling.includes(p));
    },
    {
      message: "Cannot deny a permission this role wasn't granted in the first place",
      path: ["deniedPermissions"],
    },
  );
export type InviteStaffInput = z.infer<typeof inviteStaffSchema>;

export const revokeStaffSchema = z.object({
  clinicStaffId: z.string().uuid(),
});
export type RevokeStaffInput = z.infer<typeof revokeStaffSchema>;

// A junior doctor only sees patients explicitly assigned to them at this
// clinic — this is the owner-side action that grants that visibility.
export const assignPatientSchema = z.object({
  juniorDoctorUserId: z.string().uuid(),
  patientId: z.string().uuid(),
  familyMemberId: z.string().uuid().optional(),
});
export type AssignPatientInput = z.infer<typeof assignPatientSchema>;

/** The owner's Security switches (Team & access); they apply to every branch of the organisation. */
export const updateSecuritySettingsSchema = z.object({
  maskPatientIdentifiers: z.boolean(),
  autoLockIdle: z.boolean(),
  recordingConsentPrompt: z.boolean(),
  requireSecondStep: z.boolean(),
});
export type UpdateSecuritySettingsInput = z.infer<typeof updateSecuritySettingsSchema>;

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:mm");

/** A branch's quiet hours (clinic time). Both null turns them off. */
export const updateQuietHoursSchema = z
  .object({
    quietStart: clockTime.nullable(),
    quietEnd: clockTime.nullable(),
  })
  .refine((v) => (v.quietStart === null) === (v.quietEnd === null), {
    message: "Set both times, or neither",
    path: ["quietEnd"],
  })
  .refine((v) => v.quietStart === null || v.quietStart !== v.quietEnd, {
    message: "Start and end must be different",
    path: ["quietEnd"],
  });
export type UpdateQuietHoursInput = z.infer<typeof updateQuietHoursSchema>;

/** The audit trail screen's filters, as query parameters. */
export const auditTrailQuerySchema = z.object({
  category: z.enum(AUDIT_CATEGORY).optional(),
  actorUserId: z.string().uuid().optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  before: z.string().uuid().optional(),
});
export type AuditTrailQuery = z.infer<typeof auditTrailQuerySchema>;
