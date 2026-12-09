import type { DoctorStatus } from "@careconnect/shared-types";
import { apiFetch } from "./config";

/** What the waiting-room TV shows: tokens and doctors, nothing about a patient. */
export interface WaitingRoom {
  clinicName: string;
  /** The server's clock: a TV's own is often wrong. */
  now: string;
  doctors: WaitingRoomDoctor[];
}

export interface WaitingRoomDoctor {
  id: string;
  name: string;
  status: DoctorStatus;
  /** Running late: by how much. Prayer break: back in how long (if said). */
  minutes: number | null;
  since: string | null;
  nowSeeing: string[];
  /** The next few tokens, in the order they'll be called. */
  next: string[];
  waiting: number;
}

/**
 * Public: the key in the TV's link is the only check. Called by the page and
 * then by the TV's browser. "gone" is a key that's wrong or was replaced;
 * throws if the API can't be reached or fails.
 */
export async function getWaitingRoom(key: string): Promise<WaitingRoom | "gone"> {
  const res = await apiFetch(`/waiting-room/${encodeURIComponent(key)}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return "gone";
  if (!res.ok) throw new Error(`Waiting room failed: ${res.status}`);
  return res.json();
}
