import type { PaymentMethod, PaymentRequestStatus } from "@careconnect/shared-types";
import type { SandboxCardInput } from "@careconnect/validation";
import { apiFetch } from "./config";

/**
 * The sandbox wallet's pretend phone. Public: the provider ref is the only
 * key and there's no session, so it works from the browser too.
 */
export interface SandboxWalletRequest {
  providerRef: string;
  clinicName: string;
  /** A wallet, or (paying a bill in the app) a card. */
  method: Exclude<PaymentMethod, "cash">;
  amount: number;
  status: PaymentRequestStatus;
  expiresAt: string;
  /** Masked: •••• 1234. None for a card. */
  mobile: string | null;
}

const sandboxPath = (ref: string) => `/payments/sandbox/${encodeURIComponent(ref)}`;

/** "gone" when there's no such request or the sandbox is off. */
export async function getSandboxRequest(ref: string): Promise<SandboxWalletRequest | "gone"> {
  const res = await apiFetch(sandboxPath(ref), { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) return "gone";
  if (!res.ok) throw new Error(`Sandbox wallet failed: ${res.status}`);
  return res.json();
}

export async function answerSandboxRequest(
  ref: string,
  answer: { approve: true; mpin: string } | { approve: false },
): Promise<PaymentRequestStatus | "gone" | "bad_mpin"> {
  const res = await apiFetch(`${sandboxPath(ref)}/${answer.approve ? "approve" : "decline"}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(answer.approve ? { mpin: answer.mpin } : {}),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return "gone";
  if (res.status === 400) return "bad_mpin";
  if (!res.ok) throw new Error(`Sandbox wallet failed: ${res.status}`);
  return ((await res.json()) as { status: PaymentRequestStatus }).status;
}

/** The sandbox card page's Pay: a test card and the bank's test code. */
export async function answerSandboxCard(
  ref: string,
  card: SandboxCardInput | null,
): Promise<PaymentRequestStatus | "gone" | "not_test_card" | "bad_otp"> {
  const res = await apiFetch(`${sandboxPath(ref)}/${card ? "card" : "decline"}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(card ?? {}),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return "gone";
  if (res.status === 409) {
    const body = (await res.json().catch(() => ({}))) as { code?: string };
    if (body.code === "not_test_card" || body.code === "bad_otp") return body.code;
  }
  if (!res.ok) throw new Error(`Sandbox card failed: ${res.status}`);
  return ((await res.json()) as { status: PaymentRequestStatus }).status;
}
