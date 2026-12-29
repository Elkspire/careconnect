import { authedFetch, parseJsonOrThrow } from "./authedFetch";

/** One message that didn't reach a patient, and the reason it was given. */
export interface DeliveryProblem {
  id: string;
  at: string;
  eventType: string;
  channel: "sms" | "whatsapp" | "push" | "in_app" | "email";
  /** Null for rows from before reasons were kept. */
  error: string | null;
  patientName: string | null;
}

export interface DeliveryProblems {
  /** The last 14 days, newest first. */
  failed: DeliveryProblem[];
  /** Never tried: no app, number or address, or a channel not set up. */
  notAttempted: number;
}

export async function getDeliveryProblems(clinicId: string): Promise<DeliveryProblems> {
  const res = await authedFetch(`/clinics/${clinicId}/delivery-problems`);
  return parseJsonOrThrow(res, "List delivery problems");
}
