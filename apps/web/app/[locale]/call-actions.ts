"use server";

import { videoSignalSchema } from "@careconnect/validation";
import { ApiError } from "@/lib/api/authedFetch";
import {
  getCallSession,
  getVideoSignals,
  sendVideoSignal,
  type CallSession,
  type VideoSignal,
} from "@/lib/api/video";

/** Why joining didn't work, as the call page explains it. */
export type CallRefusal =
  | "call_not_open"
  | "call_closed"
  | "not_a_call"
  | "video_not_set_up"
  | "gone"
  | "expired"
  | "generic";

export type CallSessionResult =
  | { status: "ok"; call: CallSession }
  | { status: "error"; reason: CallRefusal; opensAt?: string };

const KNOWN = ["call_not_open", "call_closed", "not_a_call", "video_not_set_up"] as const;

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

/** The sandbox's signalling. Null: the token has run out (or the sandbox is off). */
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

export async function pollSignalsAction(token: string, after: number): Promise<VideoSignal[] | null> {
  try {
    return await getVideoSignals(token, after);
  } catch (err) {
    if (err instanceof ApiError) return null;
    // The network blinked: try again on the next poll.
    return [];
  }
}
