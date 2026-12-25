"use server";

import type { CallRecordingMime } from "@careconnect/shared-types";
import { inviteCallGuestSchema, videoSignalSchema } from "@careconnect/validation";
import { ApiError } from "@/lib/api/authedFetch";
import {
  answerRecording,
  askToRecord,
  callRecordingUrl,
  cancelRecording,
  endCall,
  finishRecording,
  getCallSession,
  getGuestCallSession,
  getVideoSignals,
  inviteCallGuest,
  listCallGuests,
  markCallConnected,
  recordingUploadUrl,
  removeCallGuest,
  sendVideoSignal,
  startRecording,
  withdrawRecording,
  type CallGuest,
  type CallSession,
  type VideoSignal,
} from "@/lib/api/video";

/** Why joining didn't work, as the call page explains it. */
export type CallRefusal =
  | "call_not_open"
  | "call_closed"
  | "call_ended"
  | "not_a_call"
  | "video_not_set_up"
  | "gone"
  | "expired"
  | "generic";

export type CallSessionResult =
  | { status: "ok"; call: CallSession }
  | { status: "error"; reason: CallRefusal; opensAt?: string };

const KNOWN = ["call_not_open", "call_closed", "call_ended", "not_a_call", "video_not_set_up"] as const;

function refusal(err: unknown): { reason: CallRefusal; opensAt?: string } {
  if (err instanceof ApiError) {
    const known = KNOWN.find((k) => k === err.code);
    if (known) {
      const opensAt = typeof err.body.opensAt === "string" ? err.body.opensAt : undefined;
      return { reason: known, opensAt };
    }
    if (err.status === 404 || err.status === 400) return { reason: "gone" };
    if (err.status === 401) return { reason: "expired" };
  }
  return { reason: "generic" };
}

/** Joins a visit's call; `renew` before the token runs out, in the call. */
export async function callSessionAction(appointmentId: string, renew = false): Promise<CallSessionResult> {
  try {
    return { status: "ok", call: await getCallSession(appointmentId, renew) };
  } catch (err) {
    return { status: "error", ...refusal(err) };
  }
}

/** A caregiver joining by the link they were texted (no sign-in). */
export async function guestSessionAction(linkToken: string, renew = false): Promise<CallSessionResult> {
  try {
    return { status: "ok", call: await getGuestCallSession(linkToken, renew) };
  } catch (err) {
    return { status: "error", ...refusal(err) };
  }
}

/** Whether it worked; the call carries on either way. */
async function tried(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (err) {
    if (err instanceof ApiError) return false;
    throw err;
  }
}

export async function callConnectedAction(appointmentId: string): Promise<boolean> {
  return tried(() => markCallConnected(appointmentId));
}

export async function endCallAction(appointmentId: string): Promise<boolean> {
  return tried(() => endCall(appointmentId));
}

// ---- caregivers ----

export async function listGuestsAction(appointmentId: string): Promise<CallGuest[] | null> {
  try {
    return await listCallGuests(appointmentId);
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

export type InviteResult =
  | { status: "ok"; guest: CallGuest; link: string | null }
  | { status: "error"; reason: "name" | "email" | "too_many" | "closed" | "generic" };

export async function inviteGuestAction(
  appointmentId: string,
  input: { fullName: string; email: string },
): Promise<InviteResult> {
  const parsed = inviteCallGuestSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "error", reason: parsed.error.issues[0]?.path[0] === "fullName" ? "name" : "email" };
  }
  try {
    return { status: "ok", ...(await inviteCallGuest(appointmentId, parsed.data)) };
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.code === "too_many_guests") return { status: "error", reason: "too_many" };
      if (err.status === 409) return { status: "error", reason: "closed" };
      return { status: "error", reason: "generic" };
    }
    throw err;
  }
}

export async function removeGuestAction(appointmentId: string, guestId: string): Promise<boolean> {
  return tried(() => removeCallGuest(appointmentId, guestId));
}

// ---- recording ----

export type AskResult =
  | { status: "ok"; id: string; asked: { identity: string; name: string }[] }
  | { status: "error"; reason: "recording_off" | "patient_not_here" | "generic" };

export async function askToRecordAction(appointmentId: string, participants: string[]): Promise<AskResult> {
  try {
    return { status: "ok", ...(await askToRecord(appointmentId, participants)) };
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.code === "recording_off" || err.code === "patient_not_here") {
        return { status: "error", reason: err.code };
      }
      return { status: "error", reason: "generic" };
    }
    throw err;
  }
}

export async function startRecordingAction(recordingId: string): Promise<boolean> {
  return tried(() => startRecording(recordingId));
}
export async function cancelRecordingAction(recordingId: string): Promise<boolean> {
  return tried(() => cancelRecording(recordingId));
}
/** Where to upload a stopped recording; null if it can't be saved. */
export async function recordingUploadUrlAction(recordingId: string, mimeType: CallRecordingMime): Promise<string | null> {
  try {
    return await recordingUploadUrl(recordingId, mimeType);
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}
export async function finishRecordingAction(recordingId: string, durationSeconds: number): Promise<boolean> {
  return tried(() => finishRecording(recordingId, Math.max(0, Math.round(durationSeconds))));
}
/** The patient's or a caregiver's answer, with their call token. */
export async function answerRecordingAction(token: string, recordingId: string, allow: boolean): Promise<boolean> {
  return tried(() => answerRecording(token, recordingId, allow));
}
export async function withdrawRecordingAction(token: string, recordingId: string): Promise<boolean> {
  return tried(() => withdrawRecording(token, recordingId));
}
/** A short-lived link to play a saved recording (on the audit trail). */
export async function recordingPlayUrlAction(
  clinicId: string,
  appointmentId: string,
  recordingId: string,
): Promise<string | null> {
  try {
    return await callRecordingUrl(clinicId, appointmentId, recordingId);
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

// ---- the sandbox's signalling ----

/** Null: the token has run out (or the sandbox is off). */
export async function sendSignalAction(token: string, signal: unknown): Promise<{ id: number } | null> {
  const parsed = videoSignalSchema.safeParse(signal);
  if (!parsed.success) return null;
  try {
    return await sendVideoSignal(token, parsed.data);
  } catch (err) {
    if (err instanceof ApiError) return null;
    throw err;
  }
}

/** The messages; "removed" if this caregiver was taken out of the call; null if the token stopped working. */
export async function pollSignalsAction(token: string, after: number): Promise<VideoSignal[] | "removed" | null> {
  try {
    return await getVideoSignals(token, after);
  } catch (err) {
    if (err instanceof ApiError && err.code === "call_guest_removed") return "removed";
    if (err instanceof ApiError) return null;
    // The network blinked: try again on the next poll.
    return [];
  }
}
