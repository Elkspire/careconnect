"use server";

import { sandboxApproveSchema } from "@careconnect/validation";
import { answerSandboxRequest } from "@/lib/api/sandbox-wallet";
import type { PaymentRequestStatus } from "@careconnect/shared-types";

export type SandboxAnswer = PaymentRequestStatus | "gone" | "bad_mpin";

/** The pretend phone's Approve: any 4–5 digit MPIN, 0000 an empty wallet. */
export async function approveSandboxAction(ref: string, formData: FormData): Promise<SandboxAnswer> {
  const parsed = sandboxApproveSchema.safeParse({ mpin: formData.get("mpin") });
  if (!parsed.success) return "bad_mpin";
  return answerSandboxRequest(ref, { approve: true, mpin: parsed.data.mpin });
}

export async function declineSandboxAction(ref: string): Promise<SandboxAnswer> {
  return answerSandboxRequest(ref, { approve: false });
}
