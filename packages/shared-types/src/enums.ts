/**
 * Hand-authored enums mirroring the Postgres enum types defined in
 * supabase/migrations/0001_init.sql. Keep these in sync manually — they are
 * the TS-side source of truth that packages/validation builds Zod enums from.
 */

export const GENDER = ["male", "female", "other"] as const;
export type Gender = (typeof GENDER)[number];

export const PREFERRED_LANGUAGE = ["en", "ur", "ur-Latn"] as const;
export type PreferredLanguage = (typeof PREFERRED_LANGUAGE)[number];

export const FAMILY_RELATIONSHIP = [
  "spouse",
  "child",
  "parent",
  "sibling",
  "other",
  // Added in 0007_specific_relationships.sql — the family member form offers
  // these instead of the generic spouse/child/parent buckets above; those
  // three (plus sibling/other) stay in the enum for any pre-existing rows.
  "husband",
  "wife",
  "son",
  "daughter",
  "mother",
  "father",
] as const;
export type FamilyRelationship = (typeof FAMILY_RELATIONSHIP)[number];

export const PRACTITIONER_TYPE = [
  "doctor",
  "dentist",
  "physiotherapist",
  "psychologist",
  "nutritionist",
  "homeopath",
  "lab_diagnostic",
] as const;
export type PractitionerType = (typeof PRACTITIONER_TYPE)[number];

export const VERIFICATION_STATUS = ["unverified", "pending", "verified"] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUS)[number];

export const APPOINTMENT_SUBJECT_TYPE = ["self", "family_member"] as const;
export type AppointmentSubjectType = (typeof APPOINTMENT_SUBJECT_TYPE)[number];

export const APPOINTMENT_STATUS = [
  /** Booked in the app, holding its slot while the patient pays (0072). */
  "awaiting_payment",
  "requested",
  "booked",
  "checked_in",
  "completed",
  "cancelled",
  "no_show",
] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUS)[number];

/**
 * Where a checked-in patient is in the clinic, in order (the front-desk
 * queue board). Finishing at billing completes the appointment.
 */
export const VISIT_STAGE = ["waiting", "vitals", "ready", "with_doctor", "billing"] as const;
export type VisitStage = (typeof VISIT_STAGE)[number];

/**
 * Where a doctor is right now at a branch, shown on the Today page. "In
 * consult" also follows the queue board: calling a patient in sets it.
 */
export const DOCTOR_STATUS = ["available", "in_consult", "prayer_break", "running_late"] as const;
export type DoctorStatus = (typeof DOCTOR_STATUS)[number];

/** Quick triage at check-in (the plan's red box): any of these makes the visit urgent. */
export const TRIAGE_FLAG = [
  "chest_pain",
  "difficulty_breathing",
  "heavy_bleeding",
  "fainting",
  "high_fever_child",
  "pregnant_with_pain",
] as const;
export type TriageFlag = (typeof TRIAGE_FLAG)[number];

/** When the front desk collects the fee: after the consultation, or now (an advance). */
export const COLLECT_PAYMENT = ["after_consult", "advance"] as const;
export type CollectPayment = (typeof COLLECT_PAYMENT)[number];

/**
 * How a visit happens: at the clinic, a video or audio call, or the doctor
 * visiting the patient's home. Each doctor offers some of these at a
 * branch, each with its own fee (practice_visit_types).
 */
export const VISIT_TYPE = ["in_clinic", "video", "audio", "home"] as const;
export type VisitType = (typeof VISIT_TYPE)[number];

export const WAITLIST_STATUS = [
  "waiting",
  "offered",
  "converted",
  "expired",
  "cancelled",
] as const;
export type WaitlistStatus = (typeof WAITLIST_STATUS)[number];

/**
 * Staff roles at a clinic branch. The plan's Team & access matrix
 * (resources/1-clinic-dashboard/26-team-roles-permissions.png):
 *
 * owner: everything, and can't lose any of it.
 * doctor: a doctor working at the practice; all its patients.
 * junior_doctor: clinical work for patients explicitly assigned to them
 *   (patient_assignments); prescriptions need the owner's co-sign.
 * nurse: records, vitals and notes, but never prescriptions.
 * receptionist: schedule, bookings and billing. Clinical records only if
 *   the owner switches that on for them (off by default).
 * billing: payments only.
 *
 * 'assistant' (0016) was retired; 0029_staff_roles_permissions.sql moved
 * any remaining assistants to nurse.
 */
export const CLINIC_STAFF_ROLE = [
  "owner",
  "doctor",
  "junior_doctor",
  "nurse",
  "receptionist",
  "billing",
] as const;
export type ClinicStaffRole = (typeof CLINIC_STAFF_ROLE)[number];

export const CLINIC_STAFF_STATUS = ["invited", "active", "revoked"] as const;
export type ClinicStaffStatus = (typeof CLINIC_STAFF_STATUS)[number];

export type AssignableStaffRole = Exclude<ClinicStaffRole, "owner">;
export const ASSIGNABLE_STAFF_ROLES = CLINIC_STAFF_ROLE.filter(
  (r): r is AssignableStaffRole => r !== "owner",
);

/**
 * The plan's 11 permissions, in its order. ClinicRoleGuard checks them
 * (see RequireStaffPermission); the Staff page shows them.
 *
 * Some cover features that aren't built yet (accepting app bookings,
 * messaging, billing, campaigns, exports, the co-sign queue); they're here
 * so roles and per-person settings are right from the start.
 */
export const STAFF_PERMISSION_KEY = [
  /** Profile, history, vitals, documents. */
  "viewRecords",
  /** Add notes, vitals, documents. */
  "editRecords",
  /** Create e-prescriptions. */
  "writePrescriptions",
  /** Prescriptions go out without owner approval. */
  "signWithoutCosign",
  /** Book, reschedule, check in (and the patient list that needs). */
  "manageSchedule",
  /** Approve app bookings. */
  "acceptAppointmentRequests",
  /** Secure chat and calls. */
  "messagePatients",
  /** Invoices, payments, Sehat Card claims. */
  "billingPayments",
  /** Give money back (0073). Off until the owner turns it on. */
  "issueRefunds",
  /** Bulk SMS / WhatsApp outreach. */
  "runCampaigns",
  /** Download patient lists and reports. */
  "exportData",
  /** Invite staff and change roles. */
  "manageTeam",
] as const;
export type StaffPermissionKey = (typeof STAFF_PERMISSION_KEY)[number];

/**
 * The most each role can be granted: the plan's matrix. The owner can narrow
 * a staff member below this (branch_staff.revoked_permissions), never past
 * it. exportData and manageTeam are the owner's alone, so no role lists them.
 */
export const ROLE_PERMISSION_CEILING: Record<AssignableStaffRole, StaffPermissionKey[]> = {
  doctor: [
    "viewRecords",
    "editRecords",
    "writePrescriptions",
    "signWithoutCosign",
    "manageSchedule",
    "acceptAppointmentRequests",
    "messagePatients",
    "runCampaigns",
  ],
  junior_doctor: [
    "viewRecords",
    "editRecords",
    "writePrescriptions",
    "manageSchedule",
    "messagePatients",
  ],
  nurse: ["viewRecords", "editRecords", "manageSchedule", "messagePatients"],
  receptionist: [
    "viewRecords",
    "manageSchedule",
    "acceptAppointmentRequests",
    "messagePatients",
    "billingPayments",
    "issueRefunds",
  ],
  billing: ["billingPayments", "issueRefunds"],
};

/**
 * Inside the ceiling but switched off until the owner turns it on for that
 * person. A receptionist reading clinical records is the owner's call.
 */
export const ROLE_PERMISSION_OFF_BY_DEFAULT: Partial<Record<AssignableStaffRole, StaffPermissionKey[]>> = {
  receptionist: ["viewRecords", "issueRefunds"],
  billing: ["issueRefunds"],
};

/** What a staff member can do right now: their role's ceiling minus what's revoked. */
export function staffPermissions(
  role: ClinicStaffRole,
  revoked: readonly string[] = [],
): StaffPermissionKey[] {
  if (role === "owner") return [...STAFF_PERMISSION_KEY];
  return ROLE_PERMISSION_CEILING[role].filter((p) => !revoked.includes(p));
}

/**
 * The roles held by practitioners (owner, doctor, junior doctor). They see
 * patients' full phone numbers when the clinic masks them for other staff
 * ("show full values only to doctors").
 */
export const PRACTITIONER_STAFF_ROLES: readonly ClinicStaffRole[] = [
  "owner",
  "doctor",
  "junior_doctor",
];

export const BLOOD_GROUP = [
  "A+",
  "A-",
  "B+",
  "B-",
  "AB+",
  "AB-",
  "O+",
  "O-",
] as const;
export type BloodGroup = (typeof BLOOD_GROUP)[number];

export const RECORD_TYPE = ["prescription_photo", "lab_report", "other_document"] as const;
export type RecordType = (typeof RECORD_TYPE)[number];

/** 'clinic_push' is now used by VaultService.attachRecord — clinic staff attaching a report to a patient's own vault, distinct from that patient's own patient_upload records. */
export const RECORD_SOURCE = ["patient_upload", "clinic_push"] as const;
export type RecordSource = (typeof RECORD_SOURCE)[number];

/** What the admin verification queue actually reviews — see AdminModule. */
export const VERIFICATION_DOCUMENT_TYPE = [
  "cnic",
  "degree",
  "council_registration",
  "other",
] as const;
export type VerificationDocumentType = (typeof VERIFICATION_DOCUMENT_TYPE)[number];

export const AUDIT_ACTION = ["view", "create", "update", "delete", "export"] as const;
export type AuditAction = (typeof AUDIT_ACTION)[number];

/** `code` on the API's error when an audit entry could not be saved (AuditLogInterceptor). */
export const AUDIT_FAILURE = ["audit_view_refused", "audit_change_saved"] as const;
export type AuditFailure = (typeof AUDIT_FAILURE)[number];

/** The audit trail screen's filters (All is no filter). */
export const AUDIT_CATEGORY = ["views", "edits", "exports", "security", "refunds"] as const;
export type AuditCategory = (typeof AUDIT_CATEGORY)[number];

/**
 * Audit entries about access rather than patient data: sign-ins, verified
 * devices, staff changes, security settings. The Security filter.
 */
export const SECURITY_AUDIT_RESOURCES = [
  "session",
  "trusted_device",
  "second_step",
  "staff",
  "security_settings",
  "screen_lock",
  "staff_pin",
  "patient_assignment",
  "failed_sign_in",
] as const;

/**
 * Money given back, and attempts that were refused (no permission, or a
 * rule said no). The Refunds filter; refused attempts aren't edits.
 */
export const REFUND_AUDIT_RESOURCES = ["refund", "refund_refused"] as const;

/** `code` on the API's 423 when this sign-in session's screen is locked (the web shows the PIN pad). */
export const SCREEN_LOCKED = "screen_locked";
/** Wrong PINs in a row before a locked session is signed out. */
export const MAX_PIN_ATTEMPTS = 5;

/**
 * `code` on the API's 403 when the organisation requires the second sign-in
 * step and this device hasn't passed it; the web app sends staff to verify.
 */
export const SECOND_STEP_REQUIRED = "second_step_required";
/** Header the web app sends with the remembered-device token (cookie cc-device). */
export const DEVICE_TOKEN_HEADER = "x-cc-device";
/** How long a device that passed the second step is remembered. */
export const TRUSTED_DEVICE_DAYS = 30;

export const NOTIFICATION_CHANNEL = ["sms", "whatsapp", "push", "in_app", "email"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNEL)[number];

export const NOTIFICATION_STATUS = ["queued", "sent", "delivered", "failed"] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUS)[number];

/** How closely a clinic watches a patient (the plan's acuity chips). */
export const PATIENT_ACUITY = ["high", "medium", "low"] as const;
export type PatientAcuity = (typeof PATIENT_ACUITY)[number];

/**
 * A patient's standing at a practice, worked out rather than stored: new
 * until their first visit, then current; discharged once staff discharge
 * them, until they visit again.
 */
export const PATIENT_STATUS = ["new", "current", "discharged"] as const;
export type PatientStatus = (typeof PATIENT_STATUS)[number];

/** Who pays for a patient's care (the plan's "Insurance / payer"). */
export const PATIENT_PAYER = [
  "self_pay",
  "sehat_card",
  "state_life",
  "jubilee",
  "efu",
  "adamjee",
  "other",
] as const;
export type PatientPayer = (typeof PATIENT_PAYER)[number];
/** What a line on an invoice is (0053); payer cover rules are set per category. */
export const SERVICE_CATEGORY = ["consultation", "procedure", "lab", "imaging", "other"] as const;
export type ServiceCategory = (typeof SERVICE_CATEGORY)[number];

/** How the patient paid at the desk (0053). Insurers' shares are cover, not payments. */
export const PAYMENT_METHOD = ["cash", "jazzcash", "easypaisa", "card"] as const;
export type PaymentMethod = (typeof PAYMENT_METHOD)[number];

/** Wallets the desk sends a "request to pay" to (0054). */
export const WALLET_METHOD = ["jazzcash", "easypaisa"] as const;
export type WalletMethod = (typeof WALLET_METHOD)[number];

/**
 * How the desk settles a bill on the spot: cash, the card machine, billing
 * what's left to the payer as a claim, or (0070) sending it to the patient's
 * app to pay later. Wallets go by request.
 */
export const SETTLE_METHOD = ["cash", "card", "claim", "app"] as const;
export type SettleMethod = (typeof SETTLE_METHOD)[number];

/** How a patient pays a bill in the app (0070), through CareConnect's payment account. */
export const ONLINE_PAYMENT_METHOD = ["jazzcash", "easypaisa", "card"] as const;
export type OnlinePaymentMethod = (typeof ONLINE_PAYMENT_METHOD)[number];

export const PAYMENT_REQUEST_STATUS = ["pending", "approved", "declined", "expired", "cancelled", "failed"] as const;
export type PaymentRequestStatus = (typeof PAYMENT_REQUEST_STATUS)[number];

/** An insurance claim's way through the payer (0054). */
export const CLAIM_STATUS = ["submitted", "in_review", "query_raised", "approved", "rejected", "paid"] as const;
export type ClaimStatus = (typeof CLAIM_STATUS)[number];

/** How often a medicine is taken (0050): every day, on some weekdays, or only when needed. */
export const MEDICATION_FREQUENCY = ["daily", "specific_days", "as_needed"] as const;
export type MedicationFrequency = (typeof MEDICATION_FREQUENCY)[number];

/** When to take it, in words the patient sees in their language (0050). */
export const MEDICATION_TIMING = [
  "before_meal",
  "with_meal",
  "after_meal",
  "empty_stomach",
  "bedtime",
] as const;
export type MedicationTiming = (typeof MEDICATION_TIMING)[number];

/** A visit note's "History of present illness" chips (0059). */
export const VISIT_SYMPTOM = [
  "headache",
  "dizziness",
  "blurred_vision",
  "chest_pain",
  "breathlessness",
  "tingling_feet",
  "fever",
  "cough",
  "sore_throat",
  "abdominal_pain",
  "vomiting",
  "diarrhoea",
  "fatigue",
  "joint_pain",
  "back_pain",
  "rash",
  "itching",
] as const;
export type VisitSymptom = (typeof VISIT_SYMPTOM)[number];
export const SYMPTOM_ONSET = ["gradual", "sudden"] as const;
export type SymptomOnset = (typeof SYMPTOM_ONSET)[number];
export const SYMPTOM_TIMING = ["morning", "evening", "constant", "intermittent"] as const;
export type SymptomTiming = (typeof SYMPTOM_TIMING)[number];

/** Where it hurts on a visit note's pain map (0061). Right and left are the patient's own. */
export const PAIN_SITE = [
  "head",
  "face",
  "chest",
  "upper_abdomen",
  "lower_abdomen",
  "right_shoulder",
  "left_shoulder",
  "right_upper_arm",
  "left_upper_arm",
  "right_elbow",
  "left_elbow",
  "right_forearm",
  "left_forearm",
  "right_hand",
  "left_hand",
  "right_hip",
  "left_hip",
  "right_thigh",
  "left_thigh",
  "right_knee",
  "left_knee",
  "right_shin",
  "left_shin",
  "right_foot",
  "left_foot",
  "back_of_head",
  "neck",
  "upper_back",
  "lower_back",
  "right_shoulder_blade",
  "left_shoulder_blade",
  "right_buttock",
  "left_buttock",
  "right_back_of_thigh",
  "left_back_of_thigh",
  "right_calf",
  "left_calf",
  "right_heel",
  "left_heel",
] as const;
export type PainSite = (typeof PAIN_SITE)[number];
export const PAIN_TYPE = [
  "aching",
  "sharp",
  "burning",
  "throbbing",
  "cramping",
  "stiffness",
  "swelling",
  "numbness",
  "tingling",
  "limited_movement",
] as const;
export type PainType = (typeof PAIN_TYPE)[number];

/**
 * What a patient can pick on the pre-visit form (0067). The red flags come
 * first: picking one tells them not to wait for the appointment.
 */
export const RED_FLAG_SYMPTOM = [
  "chest_pain",
  "difficulty_breathing",
  "heavy_bleeding",
  "fainting",
  "one_sided_weakness",
  "seizure",
  "severe_abdominal_pain",
  "sudden_vision_change",
  "reduced_baby_movements",
] as const;
export type RedFlagSymptom = (typeof RED_FLAG_SYMPTOM)[number];

export const PRE_VISIT_SYMPTOM = [
  ...RED_FLAG_SYMPTOM,
  "fever",
  "cough",
  "sore_throat",
  "headache",
  "dizziness",
  "tiredness",
  "stomach_pain",
  "nausea",
  "diarrhoea",
  "burning_urination",
  "back_pain",
  "joint_pain",
  "foot_swelling",
  "rash",
  "itching",
  "acne",
  "hair_loss",
] as const;
export type PreVisitSymptom = (typeof PRE_VISIT_SYMPTOM)[number];

/** The picked symptoms that shouldn't wait for an appointment. */
export function redFlagsIn(symptoms: readonly string[]): RedFlagSymptom[] {
  return RED_FLAG_SYMPTOM.filter((s) => symptoms.includes(s));
}

/**
 * Lab results the app can explain in plain words (labs.analytes in the web
 * messages), with the unit most labs here print. No ranges: those come from
 * each report's own printout.
 */
export const LAB_ANALYTE_UNITS = {
  hemoglobin: "g/dL",
  wbc: "10^3/µL",
  platelets: "10^3/µL",
  mcv: "fL",
  total_cholesterol: "mg/dL",
  ldl: "mg/dL",
  hdl: "mg/dL",
  triglycerides: "mg/dL",
  fasting_glucose: "mg/dL",
  hba1c: "%",
  alt: "U/L",
  ast: "U/L",
  alp: "U/L",
  bilirubin: "mg/dL",
  creatinine: "mg/dL",
  urea: "mg/dL",
  uric_acid: "mg/dL",
  sodium: "mmol/L",
  potassium: "mmol/L",
  tsh: "mIU/L",
  free_t4: "ng/dL",
  vitamin_d: "ng/mL",
  vitamin_b12: "pg/mL",
  ferritin: "ng/mL",
} as const;
export type LabAnalyte = keyof typeof LAB_ANALYTE_UNITS;
export const LAB_ANALYTES = Object.keys(LAB_ANALYTE_UNITS) as [LabAnalyte, ...LabAnalyte[]];

/** The usual tests, for filling the clinic's form with their rows. */
export const LAB_PANELS = {
  cbc: ["hemoglobin", "wbc", "platelets", "mcv"],
  lipids: ["total_cholesterol", "ldl", "hdl", "triglycerides"],
  diabetes: ["fasting_glucose", "hba1c"],
  liver: ["alt", "ast", "alp", "bilirubin"],
  kidney: ["creatinine", "urea", "uric_acid", "sodium", "potassium"],
  thyroid: ["tsh", "free_t4"],
  vitamins: ["vitamin_d", "vitamin_b12", "ferritin"],
} as const satisfies Record<string, readonly LabAnalyte[]>;
export type LabPanel = keyof typeof LAB_PANELS;

/** Visits held as a call (camera off for audio) rather than in person. */
export const CALL_VISIT_TYPES = ["video", "audio"] as const satisfies readonly VisitType[];
/** A call opens this long before the visit's start... */
export const CALL_OPENS_BEFORE_MS = 15 * 60 * 1000;
/** ...and stays open this long after its scheduled end. */
export const CALL_CLOSES_AFTER_MS = 60 * 60 * 1000;
/**
 * How long a call session token lasts. The call page asks for a new one
 * before it runs out, and the API checks again who may join.
 */
export const CALL_TOKEN_TTL_SECONDS = 10 * 60;

/**
 * The video sandbox's setup messages, sent by the browsers: "hello" on
 * joining (to everyone) and "here" in answer (to whoever said hello); then
 * an offer from whoever ranks higher (doctor, patient, caregiver), its
 * answer, network candidates both ways, "bye" on leaving.
 */
export const VIDEO_CLIENT_SIGNAL_KIND = ["hello", "here", "offer", "answer", "ice", "bye"] as const;
/** ...and from the API: the doctor ended the call, or a caregiver was taken out of it. */
export const VIDEO_SIGNAL_KIND = [...VIDEO_CLIENT_SIGNAL_KIND, "end", "removed"] as const;
export type VideoSignalKind = (typeof VIDEO_SIGNAL_KIND)[number];

/** Who is in a visit's call. Caregivers join by a link the patient or doctor texted them. */
export const CALL_ROLE = ["doctor", "patient", "caregiver"] as const;
export type CallRole = (typeof CALL_ROLE)[number];
/** At most this many caregivers in one call (each browser connects to every other). */
export const CALL_MAX_GUESTS = 2;

/** A call recording: asked for, then started only once everyone in the call said yes. */
export const CALL_RECORDING_STATUS = ["asking", "declined", "cancelled", "recording", "saved"] as const;
export type CallRecordingStatus = (typeof CALL_RECORDING_STATUS)[number];
/** What a browser records sound as: Chrome and Firefox WebM, Safari MP4. */
export const CALL_RECORDING_MIME = ["audio/webm", "audio/ogg", "audio/mp4"] as const;
export type CallRecordingMime = (typeof CALL_RECORDING_MIME)[number];
/** Longest recording kept: well past any visit. */
export const CALL_RECORDING_MAX_SECONDS = 3 * 60 * 60;

/** A call's live transcript (0081): asked, agreed by everyone, then live until someone stops it. */
export const CALL_TRANSCRIPT_STATUS = ["asking", "declined", "cancelled", "live", "ended"] as const;
export type CallTranscriptStatus = (typeof CALL_TRANSCRIPT_STATUS)[number];
/** What each person can speak for the captions: Urdu or English. */
export const TRANSCRIPT_LANGUAGE = ["ur", "en"] as const;
export type TranscriptLanguage = (typeof TRANSCRIPT_LANGUAGE)[number];
/** One spoken line, and how many a browser sends at once. */
export const TRANSCRIPT_MAX_LINE = 1000;
export const TRANSCRIPT_MAX_BATCH = 20;

/**
 * A drafted visit note (0082), in SOAP order. Four sections at most this
 * long, with their headings, still fit in the note (10,000 characters).
 */
export const SOAP_SECTIONS = ["subjective", "objective", "assessment", "plan"] as const;
export type SoapSection = (typeof SOAP_SECTIONS)[number];
export const SOAP_SECTION_MAX = 2400;
/**
 * How an attempt at a draft went (0083): written by the drafter, failed,
 * out of time, or four empty sections for the doctor to write themselves.
 */
export const SOAP_DRAFT_OUTCOMES = ["drafted", "failed", "timed_out", "manual"] as const;
export type SoapDraftOutcome = (typeof SOAP_DRAFT_OUTCOMES)[number];

/** A clinic's email to its patients (0079): most people in one, and how long it can be. */
export const SCHEDULED_EMAIL_MAX_RECIPIENTS = 100;
export const SCHEDULED_EMAIL_MAX_SUBJECT = 120;
export const SCHEDULED_EMAIL_MAX_BODY = 3000;
/** When it also goes by SMS: about 4 texts' worth, so one letter doesn't cost a dozen. */
export const SCHEDULED_SMS_MAX_BODY = 600;
/** Furthest ahead one can be scheduled. */
export const SCHEDULED_EMAIL_MAX_DAYS_AHEAD = 90;
/** Where one stands: waiting, going out now, all gone, or called off. */
export const SCHEDULED_EMAIL_STATUS = ["scheduled", "sending", "sent", "cancelled"] as const;
export type ScheduledEmailStatus = (typeof SCHEDULED_EMAIL_STATUS)[number];

/**
 * Secure chat between a patient (or the account holder writing about a
 * family member they look after) and a clinic. A patient's new conversation
 * is a request until the clinic accepts it; either side's last word can be
 * followed by the clinic closing it.
 */
export const CHAT_THREAD_STATUS = ["requested", "open", "declined", "closed"] as const;
export type ChatThreadStatus = (typeof CHAT_THREAD_STATUS)[number];
/** Conversations a patient can still write in. */
export const CHAT_ACTIVE_STATUSES = ["requested", "open"] as const satisfies readonly ChatThreadStatus[];
/** A line in a conversation: a message, or what the clinic did with it. */
export const CHAT_MESSAGE_KIND = ["message", "accepted", "declined", "closed", "reopened"] as const;
export type ChatMessageKind = (typeof CHAT_MESSAGE_KIND)[number];
/** Longest message, in characters. */
export const CHAT_MAX_BODY = 2000;
/** What can be attached: documents and photos the browser can show. */
export const CHAT_FILE_MIME = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const;
export type ChatFileMime = (typeof CHAT_FILE_MIME)[number];
/**
 * Largest attachment, before encryption. Uploads and downloads pass through
 * hosted functions whose request and response bodies stop at 4.5 MB, so it
 * stays under that; the browser shrinks photos to fit before sending.
 */
export const CHAT_FILE_MAX_BYTES = 4 * 1024 * 1024;
