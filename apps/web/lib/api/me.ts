import type { ClinicStaffRole, StaffPermissionKey } from "@careconnect/shared-types";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

export interface MeResponse {
  id: string;
  phone?: string;
  email?: string;
  patient: { id: string; fullName: string; preferredLanguage: string } | null;
  practitioner: { id: string; fullName: string; verificationStatus: string } | null;
  /** A lock-screen PIN is set (the front desk can lock). */
  hasPin?: boolean;
  /** This sign-in session's screen is locked: only the PIN pad until it's entered. */
  screenLocked?: boolean;
  isPlatformAdmin?: boolean;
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

/** Sets or changes the lock-screen PIN (from an unlocked screen). */
export async function setLockPin(pin: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const res = await authedFetch("/me/pin", { method: "PUT", body: JSON.stringify({ pin }) });
  if (res.status === 400) {
    const body = (await res.json().catch(() => ({}))) as { message?: unknown };
    return { ok: false, message: Array.isArray(body.message) ? String(body.message[0]) : String(body.message ?? "") };
  }
  await parseJsonOrThrow(res, "Set PIN");
  return { ok: true };
}

/** Locks this sign-in session's screen. */
export async function lockScreen(): Promise<void> {
  const res = await authedFetch("/me/lock", { method: "POST" });
  await parseJsonOrThrow(res, "Lock screen");
}

/** The PIN pad. Wrong: how many tries are left; too many: the session has been signed out. */
export async function unlockScreen(
  pin: string,
): Promise<{ ok: true } | { ok: false; reason: "wrong_pin"; attemptsLeft: number } | { ok: false; reason: "signed_out" }> {
  const res = await authedFetch("/me/unlock", { method: "POST", body: JSON.stringify({ pin }) });
  if (res.status === 400) {
    const body = (await res.json().catch(() => ({}))) as { attemptsLeft?: number };
    return { ok: false, reason: "wrong_pin", attemptsLeft: body.attemptsLeft ?? 0 };
  }
  if (res.status === 401) {
    return { ok: false, reason: "signed_out" };
  }
  await parseJsonOrThrow(res, "Unlock screen");
  return { ok: true };
}
