import { z } from "zod";
import {
  APPOINTMENT_SUBJECT_TYPE,
  COLLECT_PAYMENT,
  DOCTOR_STATUS,
  PATIENT_PAYER,
  TRIAGE_FLAG,
  VISIT_STAGE,
  VISIT_TYPE,
} from "@careconnect/shared-types";

const bookingSubject = z
  .object({
    subjectType: z.enum(APPOINTMENT_SUBJECT_TYPE),
    familyMemberId: z.string().uuid().optional(),
  })
  .refine((v) => (v.subjectType === "family_member" ? !!v.familyMemberId : true), {
    message: "familyMemberId is required when subjectType is family_member",
    path: ["familyMemberId"],
  });

/** The availability endpoint is public and does work per day asked for. */
export const MAX_AVAILABILITY_DAYS = 31;

export const availabilityQuerySchema = z
  .object({
    practitionerId: z.string().uuid(),
    clinicId: z.string().uuid(),
    fromDate: z.string().date(),
    toDate: z.string().date(),
    /** Slots for this visit type only. Left out: in-clinic. */
    visitType: z.enum(VISIT_TYPE).optional(),
  })
  .refine((v) => v.fromDate <= v.toDate, {
    message: "fromDate must be on or before toDate",
    path: ["toDate"],
  })
  .refine(
    (v) => (Date.parse(v.toDate) - Date.parse(v.fromDate)) / 86_400_000 < MAX_AVAILABILITY_DAYS,
    { message: `Ask for at most ${MAX_AVAILABILITY_DAYS} days at a time`, path: ["toDate"] },
  );
export type AvailabilityQuery = z.infer<typeof availabilityQuerySchema>;

/** Why the patient is coming ("BP & diabetes review"). */
const visitReason = z.string().trim().max(300).optional();

export const createAppointmentSchema = bookingSubject.and(
  z
    .object({
      practitionerId: z.string().uuid(),
      clinicId: z.string().uuid(),
      scheduledStart: z.string().datetime(),
      visitType: z.enum(VISIT_TYPE).default("in_clinic"),
      /** Where the doctor goes, for a home visit. */
      visitAddress: z.string().trim().max(300).optional(),
      reason: visitReason,
    })
    .refine((v) => v.visitType !== "home" || !!v.visitAddress, {
      message: "A home visit needs the address",
      path: ["visitAddress"],
    }),
);
export type CreateAppointmentInput = z.input<typeof createAppointmentSchema>;

export const rescheduleAppointmentSchema = z.object({
  appointmentId: z.string().uuid(),
  scheduledStart: z.string().datetime(),
});
export type RescheduleAppointmentInput = z.infer<typeof rescheduleAppointmentSchema>;

export const cancelAppointmentSchema = z.object({
  appointmentId: z.string().uuid(),
  reason: z.string().max(300).optional(),
});
export type CancelAppointmentInput = z.infer<typeof cancelAppointmentSchema>;

/**
 * Checking a patient in. Only the appointment is needed; the front desk's
 * wizard also confirms the reason, ticks any triage flags, records the
 * patient's consent and says who pays and when.
 */
export const checkInAppointmentSchema = z.object({
  appointmentId: z.string().uuid(),
  reason: z.string().trim().max(300).optional(),
  triageFlags: z
    .array(z.enum(TRIAGE_FLAG))
    .max(TRIAGE_FLAG.length)
    .transform((flags) => [...new Set(flags)])
    .optional(),
  consent: z.boolean().optional(),
  payer: z.enum(PATIENT_PAYER).optional(),
  collectPayment: z.enum(COLLECT_PAYMENT).optional(),
});
export type CheckInAppointmentInput = z.infer<typeof checkInAppointmentSchema>;

/**
 * Moving a checked-in patient along the queue; "done" completes the visit.
 * `from` is the stage the screen showed: if someone else has moved the
 * patient since, the move is refused rather than undoing theirs.
 */
export const VISIT_STAGE_MOVE = [...VISIT_STAGE, "done"] as const;
export const moveVisitStageSchema = z.object({
  stage: z.enum(VISIT_STAGE_MOVE),
  from: z.enum(VISIT_STAGE).optional(),
});
export type MoveVisitStageInput = z.infer<typeof moveVisitStageSchema>;

/** The longest delay or break the desk can set, in minutes. */
export const MAX_DOCTOR_STATUS_MINUTES = 240;

/**
 * A doctor's status at a branch. Running late needs how late; a prayer
 * break may say when they'll be back; the others take no minutes.
 */
export const setDoctorStatusSchema = z
  .object({
    status: z.enum(DOCTOR_STATUS),
    minutes: z.number().int().min(1).max(MAX_DOCTOR_STATUS_MINUTES).optional(),
  })
  .refine((v) => v.status !== "running_late" || v.minutes !== undefined, {
    message: "Say how late the doctor is running",
    path: ["minutes"],
  })
  .transform((v) => ({
    status: v.status,
    minutes: v.status === "running_late" || v.status === "prayer_break" ? (v.minutes ?? null) : null,
  }));
export type SetDoctorStatusInput = z.infer<typeof setDoctorStatusSchema>;

/** Texting a doctor's patients still to be seen today that they'll start late. */
export const notifyDelaySchema = z.object({
  minutes: z.number().int().min(5).max(MAX_DOCTOR_STATUS_MINUTES),
});
export type NotifyDelayInput = z.infer<typeof notifyDelaySchema>;

export const joinWaitlistSchema = bookingSubject.and(
  z.object({
    practitionerId: z.string().uuid(),
    clinicId: z.string().uuid(),
    requestedDate: z.string().date(),
  }),
);
export type JoinWaitlistInput = z.infer<typeof joinWaitlistSchema>;

/**
 * Clinic staff booking a patient the branch already knows (Schedule's
 * "New appointment"): the account holder, or one of their family members.
 */
export const staffCreateAppointmentSchema = z.object({
  patientId: z.string().uuid(),
  familyMemberId: z.string().uuid().optional(),
  practitionerId: z.string().uuid(),
  scheduledStart: z.string().datetime(),
  /** Left out: in-clinic. Home visits need an address, so patients book those. */
  visitType: z.enum(VISIT_TYPE).exclude(["home"]).optional(),
  reason: visitReason,
});
export type StaffCreateAppointmentInput = z.infer<typeof staffCreateAppointmentSchema>;

/** One day of the clinic's schedule, as a PKT calendar date. */
export const scheduleDayQuerySchema = z.object({
  date: z.string().date(),
});
export type ScheduleDayQuery = z.infer<typeof scheduleDayQuerySchema>;

/** Declining a patient's booking request; the reason is sent to them. */
export const declineAppointmentRequestSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});
export type DeclineAppointmentRequestInput = z.infer<typeof declineAppointmentRequestSchema>;
