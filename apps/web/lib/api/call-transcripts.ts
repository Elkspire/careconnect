import type { CallRole, CallTranscriptStatus, TranscriptLanguage } from "@careconnect/shared-types";
import type { TranscriptLinesInput } from "@careconnect/validation";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";
import { apiFetch } from "./config";

/** A saved line, as the clinic reads it. */
export interface TranscriptLine {
  id: string;
  speakerName: string;
  speakerRole: CallRole;
  lang: TranscriptLanguage;
  /** Null only if it couldn't be decrypted. */
  text: string | null;
  translation: string | null;
  translationLang: TranscriptLanguage | null;
  spokenAt: string;
}

export interface CallTranscript {
  id: string;
  status: CallTranscriptStatus;
  startedAt: string | null;
  stoppedAt: string | null;
  consents: { personName: string; role: "patient" | "caregiver"; answeredAt: string | null }[];
  lines: TranscriptLine[];
}

/** What the API sends back for a line: its translation, once a provider is set up. */
export interface SentLine {
  id: string;
  translation: string | null;
  translationLang: TranscriptLanguage | null;
}

// authedFetch sets the content type itself.
const json = (body?: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body ?? {}) });
const withToken = (token: string, body?: unknown): RequestInit => ({
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  ...(body !== undefined && { body: JSON.stringify(body) }),
  cache: "no-store",
});
const id = (value: string) => encodeURIComponent(value);

// ---- the doctor, signed in ----

export async function askToTranscribe(
  appointmentId: string,
  participants: string[],
): Promise<{ id: string; asked: { identity: string; name: string }[] }> {
  const res = await authedFetch(`/video/appointments/${id(appointmentId)}/transcripts`, json({ participants }));
  return parseJsonOrThrow(res, "Ask to transcribe");
}
export async function startTranscript(transcriptId: string): Promise<void> {
  await parseJsonOrThrow(await authedFetch(`/video/transcripts/${id(transcriptId)}/start`, json()), "Start transcript");
}
export async function cancelTranscript(transcriptId: string): Promise<void> {
  await parseJsonOrThrow(await authedFetch(`/video/transcripts/${id(transcriptId)}/cancel`, json()), "Cancel transcript");
}

// ---- anyone in the call, by their call token ----

export async function answerTranscript(token: string, transcriptId: string, allow: boolean): Promise<void> {
  const res = await apiFetch(`/video/call/transcripts/${id(transcriptId)}/consent`, withToken(token, { allow }));
  await parseJsonOrThrow(res, "Answer transcript");
}
export async function stopTranscript(token: string, transcriptId: string): Promise<void> {
  const res = await apiFetch(`/video/call/transcripts/${id(transcriptId)}/stop`, withToken(token));
  await parseJsonOrThrow(res, "Stop transcript");
}
export async function sendTranscriptLines(
  token: string,
  transcriptId: string,
  lines: TranscriptLinesInput["lines"],
): Promise<SentLine[]> {
  const res = await apiFetch(`/video/call/transcripts/${id(transcriptId)}/lines`, withToken(token, { lines }));
  return (await parseJsonOrThrow<{ lines: SentLine[] }>(res, "Save transcript")).lines;
}

// ---- the clinic ----

export async function listCallTranscripts(clinicId: string, appointmentId: string): Promise<CallTranscript[]> {
  const res = await authedFetch(`/clinics/${clinicId}/appointments/${id(appointmentId)}/transcripts`);
  return (await parseJsonOrThrow<{ transcripts: CallTranscript[] }>(res, "List transcripts")).transcripts;
}
