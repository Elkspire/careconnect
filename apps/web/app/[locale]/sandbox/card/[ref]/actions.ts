"use server";

import { sandboxCardSchema } from "@careconnect/validation";
import type { PaymentRequestStatus } from "@careconnect/shared-types";
import { answerSandboxCard } from "@/lib/api/sandbox-wallet";

export type SandboxCardAnswer = PaymentRequestStatus | "gone" | "not_test_card" | "bad_otp" | "invalid";

/** The pretend card page's Pay: the provider's test cards and the bank's test code only. */
export async function payWithSandboxCardAction(ref: string, formData: FormData): Promise<SandboxCardAnswer> {
  const parsed = sandboxCardSchema.safeParse({
    number: formData.get("number"),
    expiry: formData.get("expiry"),
    cvc: formData.get("cvc"),
    otp: formData.get("otp"),
  });
  if (!parsed.success) return "invalid";
  return answerSandboxCard(ref, parsed.data);
}

export async function cancelSandboxCardAction(ref: string): Promise<SandboxCardAnswer> {
  return answerSandboxCard(ref, null);
}
