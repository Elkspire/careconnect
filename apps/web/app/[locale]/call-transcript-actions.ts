"use server";

import { transcriptLinesSchema, type TranscriptLinesInput } from "@careconnect/validation";
import { ApiError } from "@/lib/api/authedFetch";
import {
  answerTranscript,
  askToTranscribe,
  cancelTranscript,
  sendTranscriptLines,
  startTranscript,
  stopTranscript,
  type SentLine,
} from "@/lib/api/call-transcripts";

async function tried(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (err) {
    if (err instanceof ApiError) return false;
    throw err;
  }
}

export type AskTranscriptResult =
  | { status: "ok"; id: string; asked: { identity: string; name: string }[] }
  | { status: "error"; reason: "patient_not_here" | "already_live" | "transcript_off" | "generic" };

/** The doctor asks everyone else in the call to agree. */
export async function askToTranscribeAction(appointmentId: string, participants: string[]): Promise<AskTranscriptResult> {
  try {
    return { status: "ok", ...(await askToTranscribe(appointmentId, participants)) };
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.code === "patient_not_here" || err.code === "already_live" || err.code === "transcript_off") {
        return { status: "error", reason: err.code };
      }
      return { status: "error", reason: "generic" };
    }
    throw err;
  }
}
export async function startTranscriptAction(transcriptId: string): Promise<boolean> {
  return tried(() => startTranscript(transcriptId));
}
export async function cancelTranscriptAction(transcriptId: string): Promise<boolean> {
  return tried(() => cancelTranscript(transcriptId));
}
/** The patient's or a caregiver's answer, with their call token. */
export async function answerTranscriptAction(token: string, transcriptId: string, allow: boolean): Promise<boolean> {
  return tried(() => answerTranscript(token, transcriptId, allow));
}
export async function stopTranscriptAction(token: string, transcriptId: string): Promise<boolean> {
  return tried(() => stopTranscript(token, transcriptId));
}
/** Keeps lines with the visit. Null: not kept (not live any more, or offline), so try again or drop. */
export async function sendTranscriptLinesAction(
  token: string,
  transcriptId: string,
  lines: TranscriptLinesInput["lines"],
): Promise<{ status: "ok"; lines: SentLine[] } | { status: "retry" } | { status: "gone" }> {
  const parsed = transcriptLinesSchema.safeParse({ lines });
  if (!parsed.success) return { status: "gone" };
  try {
    return { status: "ok", lines: await sendTranscriptLines(token, transcriptId, parsed.data.lines) };
  } catch (err) {
    if (err instanceof ApiError) return err.status === 409 || err.status === 404 ? { status: "gone" } : { status: "retry" };
    return { status: "retry" };
  }
}
