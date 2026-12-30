import type { AcceptSoapDraftInput, SoapSectionsInput } from "@careconnect/validation";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

/** A visit's drafted note in SOAP form. */
export interface SoapDraft {
  id: string;
  /** What wrote it: "local" is the built-in outline. */
  drafter: string;
  lineCount: number;
  generatedAt: string;
  acceptedAt: string | null;
  /** Null only if it couldn't be decrypted. */
  sections: SoapSectionsInput | null;
}

export interface SoapDraftState {
  /** Whether drafting is set up at all. */
  available: boolean;
  /** Saved transcript lines to draft from. */
  lineCount: number;
  draft: SoapDraft | null;
}

const path = (clinicId: string, appointmentId: string) =>
  `/clinics/${encodeURIComponent(clinicId)}/appointments/${encodeURIComponent(appointmentId)}/soap-draft`;

export async function getSoapDraft(clinicId: string, appointmentId: string): Promise<SoapDraftState> {
  return parseJsonOrThrow(await authedFetch(path(clinicId, appointmentId)), "Get SOAP draft");
}

// authedFetch sets the content type itself.
export async function generateSoapDraft(clinicId: string, appointmentId: string): Promise<SoapDraft> {
  const res = await authedFetch(path(clinicId, appointmentId), { method: "POST", body: "{}" });
  return parseJsonOrThrow(res, "Draft SOAP note");
}

export async function acceptSoapDraft(
  clinicId: string,
  appointmentId: string,
  body: AcceptSoapDraftInput,
): Promise<SoapDraft> {
  const res = await authedFetch(`${path(clinicId, appointmentId)}/accept`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  return parseJsonOrThrow(res, "Accept SOAP draft");
}
