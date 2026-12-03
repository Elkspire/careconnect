import type { ClinicStaffRole, StaffPermissionKey } from "@careconnect/shared-types";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

export interface MeResponse {
  id: string;
  phone?: string;
  email?: string;
  patient: { id: string; fullName: string; preferredLanguage: string } | null;
  practitioner: { id: string; fullName: string; verificationStatus: string } | null;
  clinicStaff: Array<{
    clinicId: string;
    clinicSlug: string;
    clinicName: string;
    role: ClinicStaffRole;
    status: string;
    /** What they can do at this branch (role ceiling minus what's revoked). */
    permissions: StaffPermissionKey[];
    /** Their name as the clinic invited them. */
    staffName: string | null;
    /** Sign out after 10 idle minutes at this branch (the owner's Security settings). */
    autoLockIdle: boolean;
    /** The branch asks for an authenticator code on new devices, and this device hasn't given one. */
    secondStepRequired: boolean;
  }>;
}

export async function getMe(): Promise<MeResponse> {
  const res = await authedFetch("/me");
  return parseJsonOrThrow(res, "Get current user");
}

/**
 * Clinic dashboard routes are keyed by slug in the URL (see the [clinicSlug]
 * route folder), but every clinic-staff API endpoint still keys on the real
 * clinic UUID — each clinic page resolves the slug back to a real
 * clinicId/role via this before making any other API call, the same
 * slug-then-resolve pattern the public practitioner/booking pages use.
 */
export async function resolveClinicStaffBySlug(
  clinicSlug: string,
): Promise<MeResponse["clinicStaff"][number] | null> {
  const me = await getMe();
  return (
    me.clinicStaff.find((s) => s.clinicSlug === clinicSlug && s.status === "active") ?? null
  );
}

/** Puts this sign-in on the audit trail of each branch the user works at. */
export async function recordSignIn(): Promise<void> {
  const res = await authedFetch("/me/sign-ins", { method: "POST" });
  await parseJsonOrThrow(res, "Record sign-in");
}

/** Whether the user has set up their authenticator app (the second sign-in step). */
export async function getAuthenticatorStatus(): Promise<{ enrolled: boolean }> {
  const res = await authedFetch("/me/authenticator");
  return parseJsonOrThrow(res, "Get authenticator status");
}

/** A new authenticator secret, and the otpauth:// link for its QR code. */
export async function startAuthenticatorSetup(): Promise<{ secret: string; otpauthUrl: string }> {
  const res = await authedFetch("/me/authenticator", { method: "POST" });
  return parseJsonOrThrow(res, "Start authenticator set-up");
}

/**
 * Checks a code from the app. Right: a token that lets this device skip the
 * second step for a while. Wrong, or too many wrong: says which.
 */
export async function verifyAuthenticatorCode(
  code: string,
): Promise<{ token: string; expiresAt: string } | { refused: "wrong_code" | "locked" }> {
  const res = await authedFetch("/me/authenticator/verify", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
  if (res.status === 400 || res.status === 429) {
    const body = (await res.json().catch(() => ({}))) as { code?: string };
    return { refused: body.code === "locked" ? "locked" : "wrong_code" };
  }
  return parseJsonOrThrow(res, "Verify authenticator code");
}
