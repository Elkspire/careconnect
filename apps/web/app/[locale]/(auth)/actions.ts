"use server";

import { cookies } from "next/headers";
import QRCode from "qrcode";
import { TRUSTED_DEVICE_DAYS } from "@careconnect/shared-types";
import { DEVICE_COOKIE } from "@/lib/api/authedFetch";
import {
  getAuthenticatorStatus,
  recordSignIn,
  startAuthenticatorSetup,
  verifyAuthenticatorCode,
} from "@/lib/api/me";

/**
 * Right after the SMS code: puts the sign-in on the audit trail of each
 * clinic the user works at. Best effort: a failure here never stops the
 * sign-in itself.
 */
export async function recordSignInAction(): Promise<void> {
  await recordSignIn().catch(() => undefined);
}

export type SecondStepStart =
  | { kind: "verify" }
  | { kind: "enroll"; qrSvg: string; secret: string };

/**
 * Where the second sign-in step starts: a code from an authenticator that's
 * set up, or setting one up (a fresh secret and its QR code, drawn here).
 */
export async function startSecondStepAction(): Promise<SecondStepStart> {
  if ((await getAuthenticatorStatus()).enrolled) {
    return { kind: "verify" };
  }
  const { secret, otpauthUrl } = await startAuthenticatorSetup();
  const qrSvg = await QRCode.toString(otpauthUrl, { type: "svg", margin: 1, width: 176 });
  return { kind: "enroll", qrSvg, secret };
}

/**
 * Checks the code; when it's right, remembers this device for 30 days in an
 * httpOnly cookie the page's scripts can't read.
 */
export async function verifySecondStepAction(
  code: string,
): Promise<{ ok: true } | { ok: false; reason: "wrong_code" | "locked" }> {
  const result = await verifyAuthenticatorCode(code);
  if ("refused" in result) {
    return { ok: false, reason: result.refused };
  }
  (await cookies()).set(DEVICE_COOKIE, result.token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: TRUSTED_DEVICE_DAYS * 24 * 60 * 60,
  });
  return { ok: true };
}
