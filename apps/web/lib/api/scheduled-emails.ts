import type { ScheduledEmailStatus } from "@careconnect/shared-types";
import type { ScheduledEmailInput } from "@careconnect/validation";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

/** A patient of the clinic who can be added to an email. */
export interface EmailRecipientOption {
  patientId: string;
  name: string;
  mrn: string | null;
  email: string | null;
}

export interface ScheduledEmailSummary {
  id: string;
  subject: string;
  senderName: string;
  sendAt: string;
  recipientCount: number;
  cancelledAt: string | null;
  createdAt: string;
  /** The first recipient by name, for "Rabia Noor and 3 more". */
  firstName: string | null;
  /** Email copies waiting, gone, failed, and in all. */
  waiting: number;
  sent: number;
  failed: number;
  emails: number;
  status: ScheduledEmailStatus;
  sms: number;
  smsFailed: number;
}

export interface ScheduledEmailRecipient {
  patientId: string;
  name: string;
  email: string | null;
  /** The email copy's status, or in_app_only when it goes only to the app. */
  status: "queued" | "sent" | "delivered" | "failed" | "cancelled" | "in_app_only";
  inApp: boolean;
  /** When a waiting copy goes, later than sendAt during quiet hours. */
  sendAfter: string | null;
  smsStatus: "queued" | "sent" | "delivered" | "failed" | "cancelled" | null;
  emailError?: string | null;
  smsError?: string | null;
}

export interface ScheduledEmailDetail extends Omit<ScheduledEmailSummary, "firstName"> {
  body: string;
  /** One patient's copy exactly as it goes: their name in, signed. */
  preview: string;
  recipients: ScheduledEmailRecipient[];
}

const base = (clinicId: string) => `/clinics/${clinicId}/scheduled-emails`;

export async function listScheduledEmails(clinicId: string): Promise<ScheduledEmailSummary[]> {
  const res = await authedFetch(base(clinicId));
  return parseJsonOrThrow(res, "List scheduled emails");
}

export async function searchEmailRecipients(clinicId: string, q: string): Promise<EmailRecipientOption[]> {
  const res = await authedFetch(`${base(clinicId)}/recipients?q=${encodeURIComponent(q)}`);
  return parseJsonOrThrow(res, "Search email recipients");
}

export async function getScheduledEmail(clinicId: string, id: string): Promise<ScheduledEmailDetail> {
  const res = await authedFetch(`${base(clinicId)}/${id}`);
  return parseJsonOrThrow(res, "Get scheduled email");
}

export async function createScheduledEmail(clinicId: string, input: ScheduledEmailInput): Promise<ScheduledEmailDetail> {
  const res = await authedFetch(base(clinicId), { method: "POST", body: JSON.stringify(input) });
  return parseJsonOrThrow(res, "Schedule email");
}

export async function cancelScheduledEmail(clinicId: string, id: string): Promise<{ id: string; cancelled: number }> {
  const res = await authedFetch(`${base(clinicId)}/${id}/cancel`, { method: "POST" });
  return parseJsonOrThrow(res, "Cancel scheduled email");
}
