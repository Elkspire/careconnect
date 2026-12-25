import type {
  AvailabilityQuery,
  CancelAppointmentInput,
  CreateAppointmentInput,
  JoinWaitlistInput,
  PreVisitFormInput,
  RescheduleAppointmentInput,
} from "@careconnect/validation";
import type { PreVisitSymptom, VisitType } from "@careconnect/shared-types";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";
import { apiFetch } from "./config";

export interface DayAvailability {
  date: string;
  slots: Array<{ start: string; end: string }>;
}

export interface Appointment {
  id: string;
  patientId: string;
  subjectType: string;
  familyMemberId: string | null;
  practitionerId: string;
  clinicId: string;
  scheduledStart: string;
  scheduledEnd: string;
  /** "requested": waiting for the clinic to accept it. */
  status: string;
  /** Why the patient is coming. */
  reason: string | null;
  cancellationReason: string | null;
  visitType: VisitType;
  /** The fee quoted at booking; null for appointments from before fees were kept. */
  fee: string | null;
  visitAddress: string | null;
}

export interface MyAppointment extends Appointment {
  practitionerFullName: string;
  practitionerSlug: string;
  /** Where: the clinic (branch) the visit is at. */
  clinicName: string;
  clinicArea: string;
  clinicCity: string;
  /** When the pre-visit form was last sent; null if it hasn't been. */
  preVisitSentAt: string | null;
  /** "awaiting_payment": how long the slot is held for its payment. */
  paymentDueAt: string | null;
  /** Paid in the app as it was booked. */
  prepaidAmount: number | null;
  prepaidMethod: string | null;
  /** "due" or "refunded" once the payment goes back. */
  prepaidRefund: string | null;
  /** The doctor sent its visit summary. */
  summarySentAt: string | null;
  /** A call the doctor ended. */
  callEndedAt: string | null;
}

/** What the patient told the doctor before the visit. */
export interface PreVisitForm {
  appointmentId: string;
  symptoms: PreVisitSymptom[];
  otherSymptoms: string | null;
  seenBefore: boolean;
  discuss: string | null;
  longTermConditions: string | null;
  medicines: string | null;
  allergies: string | null;
  submittedAt: string;
}

export interface WaitlistEntry {
  id: string;
  subjectType: string;
  familyMemberId: string | null;
  practitionerId: string;
  practitionerFullName: string;
  practitionerSlug: string;
  clinicId: string;
  clinicName: string;
  requestedDate: string;
  status: string;
  createdAt: string;
}

// Public — no auth required, so a patient can preview slots before signing in.
export async function getAvailability(query: AvailabilityQuery): Promise<DayAvailability[]> {
  const params = new URLSearchParams({
    practitionerId: query.practitionerId,
    clinicId: query.clinicId,
    fromDate: query.fromDate,
    toDate: query.toDate,
  });
  if (query.visitType) params.set("visitType", query.visitType);
  const res = await apiFetch(`/booking/availability?${params.toString()}`, {
    cache: "no-store",
  });
  return parseJsonOrThrow(res, "Get availability");
}

export async function createAppointment(input: CreateAppointmentInput): Promise<Appointment> {
  const res = await authedFetch("/booking/appointments", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Create appointment");
}

export async function rescheduleAppointment(
  input: RescheduleAppointmentInput,
): Promise<Appointment> {
  const res = await authedFetch("/booking/appointments/reschedule", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Reschedule appointment");
}

export async function cancelAppointment(input: CancelAppointmentInput): Promise<Appointment> {
  const res = await authedFetch("/booking/appointments/cancel", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Cancel appointment");
}

export async function listMyAppointments(): Promise<MyAppointment[]> {
  const res = await authedFetch("/booking/appointments");
  return parseJsonOrThrow(res, "List appointments");
}

export async function getMyPreVisitForm(appointmentId: string): Promise<PreVisitForm | null> {
  const res = await authedFetch(`/booking/appointments/${appointmentId}/pre-visit-form`);
  return (await parseJsonOrThrow<{ form: PreVisitForm | null }>(res, "Get pre-visit form")).form;
}

export async function savePreVisitForm(appointmentId: string, input: PreVisitFormInput): Promise<void> {
  const res = await authedFetch(`/booking/appointments/${appointmentId}/pre-visit-form`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
  await parseJsonOrThrow(res, "Save pre-visit form");
}

export async function joinWaitlist(input: JoinWaitlistInput): Promise<WaitlistEntry> {
  const res = await authedFetch("/booking/waitlist", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, "Join waitlist");
}

export async function listMyWaitlist(): Promise<WaitlistEntry[]> {
  const res = await authedFetch("/booking/waitlist");
  return parseJsonOrThrow(res, "List waitlist");
}

export async function leaveWaitlist(id: string): Promise<void> {
  const res = await authedFetch(`/booking/waitlist/${id}`, { method: "DELETE" });
  if (!res.ok) {
    throw new Error(`Leave waitlist failed: ${res.status}`);
  }
}
