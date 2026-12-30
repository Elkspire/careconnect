"use server";

import { acceptSoapDraftSchema, type SoapSectionsInput } from "@careconnect/validation";
import { ApiError } from "@/lib/api/authedFetch";
import { acceptSoapDraft, generateSoapDraft, type SoapDraft } from "@/lib/api/soap-drafts";

const DRAFT_ERRORS = ["soap_off", "no_transcript", "note_signed", "draft_failed"] as const;
const ACCEPT_ERRORS = ["note_signed", "already_accepted", "draft_replaced"] as const;

export type DraftSoapResult =
  | { status: "ok"; draft: SoapDraft }
  | { status: "error"; reason: (typeof DRAFT_ERRORS)[number] | "generic" };
export type AcceptSoapResult =
  | { status: "ok"; draft: SoapDraft }
  | { status: "error"; reason: (typeof ACCEPT_ERRORS)[number] | "empty" | "generic" };

const reason = <T extends string>(err: unknown, known: readonly T[]): T | "generic" => {
  if (!(err instanceof ApiError)) throw err;
  return known.find((k) => k === err.code) ?? "generic";
};

/** Drafts the visit's note (again) from its transcript and pre-visit answers. */
export async function draftSoapAction(clinicId: string, appointmentId: string): Promise<DraftSoapResult> {
  try {
    return { status: "ok", draft: await generateSoapDraft(clinicId, appointmentId) };
  } catch (err) {
    return { status: "error", reason: reason(err, DRAFT_ERRORS) };
  }
}

/** Accepts the draft as the doctor changed it; their note editor then adds it to the note. */
export async function acceptSoapAction(
  clinicId: string,
  appointmentId: string,
  draftId: string,
  sections: SoapSectionsInput,
): Promise<AcceptSoapResult> {
  const parsed = acceptSoapDraftSchema.safeParse({ draftId, sections });
  if (!parsed.success) return { status: "error", reason: "empty" };
  try {
    return { status: "ok", draft: await acceptSoapDraft(clinicId, appointmentId, parsed.data) };
  } catch (err) {
    return { status: "error", reason: reason(err, ACCEPT_ERRORS) };
  }
}
