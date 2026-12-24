import type { CallRecordingMime, CallRecordingStatus, CallRole, VideoSignalKind } from "@careconnect/shared-types";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";
import { apiFetch } from "./config";

/** What the browser needs to join a visit's call (the session routes). */
export interface CallSession {
  /** "sandbox" for now; a real provider's client is picked by this. */
  provider: string;
  /** Short-lived: about 10 minutes. The call page renews it. */
  token: string;
  expiresAt: string;
  /** A real provider's server; null for the sandbox. */
  url: string | null;
  iceServers: { urls: string[] }[];
  room: string;
  role: CallRole;
  /** This person in the room (guest:<id> for a caregiver), and their name as the others see it. */
  identity: string;
  name: string;
  /** An audio visit: no camera. */
  audioOnly: boolean;
  /** For the doctor: the practice records calls (always only with consent). */
  recordingAllowed: boolean;
  closesAt: string;
  visit: {
    id: string;
    visitType: string;
    scheduledStart: string;
    scheduledEnd: string;
    clinicName: string;
    practitionerFullName: string;
    personName: string;
  };
  /** For the doctor: whose record to open beside the call. */
  record: { patientId: string; familyMemberId: string | null } | null;
}

export interface VideoSignal {
  id: number;
  /** Who sent it: someone in the room, or "server". */
  from: string;
  kind: VideoSignalKind;
  payload: unknown;
}

/** A caregiver in (or invited to) a call. */
export interface CallGuest {
  id: string;
  identity: string;
  fullName: string;
  /** Masked. */
  phone: string;
  invitedByRole: "doctor" | "patient";
  delivery: { status: "sent" | "failed"; error?: string; at: string } | null;
  joinedAt: string | null;
}

export interface CallRecording {
  id: string;
  status: CallRecordingStatus;
  askedAt: string;
  startedAt: string | null;
  stoppedAt: string | null;
  durationSeconds: number | null;
  sizeBytes: number | null;
  consents: { personName: string; role: "patient" | "caregiver"; answeredAt: string | null; withdrawnAt: string | null }[];
}

const call = (appointmentId: string, rest = "") => `/video/appointments/${encodeURIComponent(appointmentId)}${rest}`;
const post = (body?: unknown): RequestInit => ({
  method: "POST",
  body: JSON.stringify(body ?? {}),
});

/** Joins (or, with `renew`, stays in) a visit's call. */
export async function getCallSession(appointmentId: string, renew = false): Promise<CallSession> {
  return parseJsonOrThrow(await authedFetch(call(appointmentId, "/session"), post(renew ? { renew: true } : {})), "Join call");
}

export async function markCallConnected(appointmentId: string): Promise<void> {
  await parseJsonOrThrow(await authedFetch(call(appointmentId, "/connected"), post()), "Call connected");
}

export async function endCall(appointmentId: string): Promise<{ endedAt: string }> {
  return parseJsonOrThrow(await authedFetch(call(appointmentId, "/end"), post()), "End call");
}

export async function listCallGuests(appointmentId: string): Promise<CallGuest[]> {
  const res = await authedFetch(call(appointmentId, "/guests"));
  return (await parseJsonOrThrow<{ guests: CallGuest[] }>(res, "List caregivers")).guests;
}

export async function inviteCallGuest(
  appointmentId: string,
  input: { fullName: string; phone: string },
): Promise<{ guest: CallGuest; link: string | null }> {
  return parseJsonOrThrow(await authedFetch(call(appointmentId, "/guests"), post(input)), "Invite caregiver");
}

export async function removeCallGuest(appointmentId: string, guestId: string): Promise<void> {
  await parseJsonOrThrow(
    await authedFetch(call(appointmentId, `/guests/${encodeURIComponent(guestId)}`), { method: "DELETE" }),
    "Remove caregiver",
  );
}

export async function askToRecord(
  appointmentId: string,
  participants: string[],
): Promise<{ id: string; asked: { identity: string; name: string }[] }> {
  return parseJsonOrThrow(await authedFetch(call(appointmentId, "/recordings"), post({ participants })), "Ask to record");
}

const recording = (recordingId: string, action: string) => `/video/recordings/${encodeURIComponent(recordingId)}/${action}`;

export async function startRecording(recordingId: string): Promise<void> {
  await parseJsonOrThrow(await authedFetch(recording(recordingId, "start"), post()), "Start recording");
}
export async function cancelRecording(recordingId: string): Promise<void> {
  await parseJsonOrThrow(await authedFetch(recording(recordingId, "cancel"), post()), "Cancel recording");
}
export async function recordingUploadUrl(recordingId: string, mimeType: CallRecordingMime): Promise<string> {
  const res = await authedFetch(recording(recordingId, "upload"), post({ mimeType }));
  return (await parseJsonOrThrow<{ url: string }>(res, "Recording upload")).url;
}
export async function finishRecording(recordingId: string, durationSeconds: number): Promise<void> {
  await parseJsonOrThrow(await authedFetch(recording(recordingId, "finish"), post({ durationSeconds })), "Save recording");
}

/** A visit's recordings, for the clinic. */
export async function listCallRecordings(clinicId: string, appointmentId: string): Promise<CallRecording[]> {
  const res = await authedFetch(`/clinics/${clinicId}/appointments/${encodeURIComponent(appointmentId)}/recordings`);
  return (await parseJsonOrThrow<{ recordings: CallRecording[] }>(res, "List recordings")).recordings;
}
export async function callRecordingUrl(clinicId: string, appointmentId: string, recordingId: string): Promise<string> {
  const res = await authedFetch(
    `/clinics/${clinicId}/appointments/${encodeURIComponent(appointmentId)}/recordings/${encodeURIComponent(recordingId)}/url`,
  );
  return (await parseJsonOrThrow<{ url: string }>(res, "Play recording")).url;
}

// ---- with the call token instead of a sign-in ----

const withToken = (token: string): HeadersInit => ({
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
});

/** A caregiver joining by their link. */
export async function getGuestCallSession(linkToken: string, renew = false): Promise<CallSession> {
  const res = await apiFetch("/video/guests/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(renew ? { token: linkToken, renew: true } : { token: linkToken }),
    cache: "no-store",
  });
  return parseJsonOrThrow(res, "Join call");
}

export async function answerRecording(token: string, recordingId: string, allow: boolean): Promise<void> {
  const res = await apiFetch(`/video/call/recordings/${encodeURIComponent(recordingId)}/consent`, {
    method: "POST",
    headers: withToken(token),
    body: JSON.stringify({ allow }),
    cache: "no-store",
  });
  await parseJsonOrThrow(res, "Answer recording");
}

export async function withdrawRecording(token: string, recordingId: string): Promise<void> {
  const res = await apiFetch(`/video/call/recordings/${encodeURIComponent(recordingId)}/withdraw`, {
    method: "POST",
    headers: withToken(token),
    cache: "no-store",
  });
  await parseJsonOrThrow(res, "Stop recording");
}

export async function sendVideoSignal(
  token: string,
  signal: { kind: VideoSignalKind; to?: string; payload?: unknown },
): Promise<{ id: number }> {
  const res = await apiFetch("/video/sandbox/signals", {
    method: "POST",
    headers: withToken(token),
    body: JSON.stringify(signal),
    cache: "no-store",
  });
  return parseJsonOrThrow(res, "Send call signal");
}

export async function getVideoSignals(token: string, after: number): Promise<VideoSignal[]> {
  const res = await apiFetch(`/video/sandbox/signals?after=${after}`, {
    headers: withToken(token),
    cache: "no-store",
  });
  return (await parseJsonOrThrow<{ signals: VideoSignal[] }>(res, "Get call signals")).signals;
}
