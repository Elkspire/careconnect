import { z } from "zod";
import { GENDER, PRACTITIONER_TYPE, VISIT_TYPE } from "@careconnect/shared-types";

export const registerPractitionerSchema = z.object({
  fullName: z.string().min(1).max(120),
  gender: z.enum(GENDER),
  practitionerType: z.enum(PRACTITIONER_TYPE),
  councilRegistrationNo: z.string().min(1).max(60),
  bio: z.string().max(2000).optional(),
  languages: z.array(z.string().min(1).max(40)).min(1),
  specialtyIds: z.array(z.string().uuid()).min(1),
});
export type RegisterPractitionerInput = z.infer<typeof registerPractitionerSchema>;

export const updatePractitionerProfileSchema = registerPractitionerSchema
  .omit({ councilRegistrationNo: true })
  .partial();
export type UpdatePractitionerProfileInput = z.infer<typeof updatePractitionerProfileSchema>;

/** Admin-only: sets verification_status after registration is checked against the national register. */
export const setVerificationStatusSchema = z.object({
  practitionerId: z.string().uuid(),
  status: z.enum(["unverified", "pending", "verified"]),
});
export type SetVerificationStatusInput = z.infer<typeof setVerificationStatusSchema>;

// Clinic-local (Asia/Karachi) wall-clock times; "HH:mm" compares correctly
// as a string, so no parsing is needed for the ordering checks below.
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:mm");

const dayTimeRange = z
  .object({
    start: hhmm,
    end: hhmm,
    /**
     * Only these visit types can be booked in this sitting ("Sat 10-2,
     * video only"). Left out: any visit type the doctor offers.
     */
    visitTypes: z.array(z.enum(VISIT_TYPE)).min(1).optional(),
  })
  .refine((r) => r.end > r.start, {
    message: "Each time range must end after it starts",
    path: ["end"],
  });

const dayRanges = z
  .array(dayTimeRange)
  .default([])
  .refine(
    (ranges) => {
      const sorted = [...ranges].sort((a, b) => a.start.localeCompare(b.start));
      return sorted.every((r, i) => i === 0 || r.start >= sorted[i - 1]!.end);
    },
    { message: "Time ranges on the same day can't overlap" },
  );

export const WEEKDAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type WeekdayKey = (typeof WEEKDAY_KEYS)[number];

const weeklyTimings = z.object({
  mon: dayRanges,
  tue: dayRanges,
  wed: dayRanges,
  thu: dayRanges,
  fri: dayRanges,
  sat: dayRanges,
  sun: dayRanges,
});
export type WeeklyTimings = z.infer<typeof weeklyTimings>;

/** A visit type the doctor offers at this branch, at its own fee (PKR). */
export const visitTypeFeeSchema = z.object({
  visitType: z.enum(VISIT_TYPE),
  fee: z.number().nonnegative().max(1_000_000),
  /** Paid in the app when it's booked there (0073); off when left out. */
  prepay: z.boolean().optional(),
});
export type VisitTypeFee = z.infer<typeof visitTypeFeeSchema>;

/**
 * A break that repeats every week on the chosen days, e.g. "Lunch & prayer
 * break" 13:00-14:00 Mon-Sat. Nothing can be booked across it.
 */
export const scheduleBreakSchema = z
  .object({
    label: z.string().trim().min(1).max(60),
    days: z.array(z.enum(WEEKDAY_KEYS)).min(1),
    start: hhmm,
    end: hhmm,
  })
  .refine((b) => b.end > b.start, {
    message: "A break must end after it starts",
    path: ["end"],
  });
export type ScheduleBreak = z.infer<typeof scheduleBreakSchema>;

export const MAX_SCHEDULE_BREAKS = 5;

export const upsertPractitionerClinicSchema = z
  .object({
    clinicId: z.string().uuid(),
    /**
     * The in-clinic fee, for callers that don't send visitTypes: the
     * doctor then offers in-clinic visits only, at this fee.
     */
    consultationFee: z.number().nonnegative().optional(),
    visitTypes: z
      .array(visitTypeFeeSchema)
      .min(1, "Offer at least one visit type")
      .refine((v) => new Set(v.map((x) => x.visitType)).size === v.length, {
        message: "Each visit type once",
      })
      .optional(),
    slotLengthMinutes: z.number().int().min(5).max(240),
    dailyPatientCap: z.number().int().positive().optional(),
    timings: weeklyTimings,
    breaks: z.array(scheduleBreakSchema).max(MAX_SCHEDULE_BREAKS).default([]),
    isActive: z.boolean().default(true),
    cancellationWindowHours: z.number().int().min(0).max(168).default(24),
    /** Patients' own bookings wait for the clinic to accept them. */
    requiresApproval: z.boolean().default(false),
  })
  .refine((v) => v.visitTypes !== undefined || v.consultationFee !== undefined, {
    message: "Give the visit types and their fees",
    path: ["visitTypes"],
  })
  .refine(
    (v) => {
      // A sitting limited to visit types the doctor doesn't offer could
      // never be booked: almost certainly a mistake.
      const offered = new Set(v.visitTypes?.map((x) => x.visitType) ?? ["in_clinic"]);
      return WEEKDAY_KEYS.every((d) =>
        (v.timings[d] ?? []).every((r) => !r.visitTypes || r.visitTypes.some((t) => offered.has(t))),
      );
    },
    { message: "A sitting is limited to a visit type you don't offer", path: ["timings"] },
  );
export type UpsertPractitionerClinicInput = z.infer<typeof upsertPractitionerClinicSchema>;

export const createClinicSchema = z.object({
  name: z.string().min(1).max(160),
  city: z.string().min(1).max(80),
  area: z.string().min(1).max(80),
  address: z.string().min(1).max(300),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  phone: phoneNumberOrUndefined(),
});
export type CreateClinicInput = z.infer<typeof createClinicSchema>;

export const createPractitionerLeaveSchema = z
  .object({
    clinicId: z.string().uuid().optional(),
    startsOn: z.string().date(),
    endsOn: z.string().date(),
    reason: z.string().max(300).optional(),
  })
  .refine((v) => v.startsOn <= v.endsOn, {
    message: "startsOn must be on or before endsOn",
    path: ["endsOn"],
  });
export type CreatePractitionerLeaveInput = z.infer<typeof createPractitionerLeaveSchema>;

/** How far ahead a one-off block can go, and how long one can be. */
export const MAX_BLOCK_DAYS_AHEAD = 366;
export const MAX_BLOCK_HOURS = 24 * 14;

/**
 * A one-off block in a doctor's diary ("OT — elective C-section", a
 * meeting): nothing can be booked in it. Times are full ISO instants.
 */
export const createScheduleBlockSchema = z
  .object({
    /** Whose diary. Left out: the caller's own. */
    practitionerId: z.string().uuid().optional(),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    reason: z.string().trim().min(1).max(120),
  })
  .refine((b) => Date.parse(b.endsAt) > Date.parse(b.startsAt), {
    message: "A block must end after it starts",
    path: ["endsAt"],
  })
  .refine((b) => Date.parse(b.endsAt) - Date.parse(b.startsAt) <= MAX_BLOCK_HOURS * 3_600_000, {
    message: "For more than two weeks, add leave instead",
    path: ["endsAt"],
  });
export type CreateScheduleBlockInput = z.infer<typeof createScheduleBlockSchema>;

function phoneNumberOrUndefined() {
  return z
    .string()
    .regex(/^\+[1-9]\d{7,14}$/)
    .optional();
}
