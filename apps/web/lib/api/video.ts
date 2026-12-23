import type { VideoSignalKind } from "@careconnect/shared-types";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";
import { apiFetch } from "./config";

/** What the browser needs to join a visit's call (POST /video/appointments/:id/session). */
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
  role: "patient" | "doctor";
  /** An audio visit: no camera. */
  audioOnly: boolean;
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
  kind: VideoSignalKind;
  payload: unknown;
}

/** Joins (or, with `renew`, stays in) a visit's call. */
export async function getCallSession(appointmentId: string, renew = false): Promise<CallSession> {
  const res = await authedFetch(`/video/appointments/${encodeURIComponent(appointmentId)}/session`, {
    method: "POST",
    body: JSON.stringify(renew ? { renew: true } : {}),
  });
  return parseJsonOrThrow(res, "Join call");
}

// The sandbox's signalling: the call token is the permission, not the sign-in.
const withToken = (token: string): HeadersInit => ({
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
});

export async function sendVideoSignal(
  token: string,
  signal: { kind: VideoSignalKind; payload?: unknown },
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
