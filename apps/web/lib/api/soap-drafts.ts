import type { AcceptSoapDraftInput, DraftSoapInput, SoapSectionsInput } from "@careconnect/validation";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

/** A visit's drafted note in SOAP form. */
export interface SoapDraft {
  id: string;
  /** What wrote it: "local" is the built-in outline, "manual" the doctor by hand. */
  drafter: string;
  lineCount: number;
  generatedAt: string;
  acceptedAt: string | null;
  /** Null only if it couldn't be decrypted. */
  sections: SoapSectionsInput | null;
}

export interface SoapDraftState {
  /** Whether AI notes are on at this branch (the owner's switch). */
  enabled: boolean;
  /** What drafts automatically; null when nothing is set up (only by hand then). */
  drafter: string | null;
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
export async function generateSoapDraft(
  clinicId: string,
  appointmentId: string,
  mode: DraftSoapInput["mode"],
): Promise<SoapDraft> {
  const res = await authedFetch(path(clinicId, appointmentId), { method: "POST", body: JSON.stringify({ mode }) });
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

/** How a month of AI notes went at a branch: counts only. */
export interface AiNotesMonth {
  attempts: number;
  drafted: number;
  failed: number;
  timedOut: number;
  manual: number;
  inputChars: number;
  outputChars: number;
  /** Of the drafts that came back; null if none did. */
  averageMs: number | null;
}

export interface AiNotesSettings {
  enabled: boolean;
  /** False when the API can't keep drafts (no encryption keys). */
  ready: boolean;
  drafter: string | null;
  timeoutMs: number;
  usage: { thisMonth: AiNotesMonth; lastMonth: AiNotesMonth };
}

const settingsPath = (clinicId: string) => `/clinics/${encodeURIComponent(clinicId)}/ai-notes`;

export async function getAiNotesSettings(clinicId: string): Promise<AiNotesSettings> {
  return parseJsonOrThrow(await authedFetch(settingsPath(clinicId)), "Get AI notes settings");
}

export async function setAiNotesEnabled(clinicId: string, enabled: boolean): Promise<AiNotesSettings> {
  const res = await authedFetch(settingsPath(clinicId), { method: "PUT", body: JSON.stringify({ enabled }) });
  return parseJsonOrThrow(res, "Save AI notes settings");
}
