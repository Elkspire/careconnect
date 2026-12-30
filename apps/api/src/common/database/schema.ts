/**
 * Hand-authored Drizzle schema mirroring supabase/migrations/0001_init.sql.
 *
 * This should normally be generated via `drizzle-kit pull` against a running
 * local Supabase instance (see package.json's `db:pull` script), which is
 * the source of truth going forward. It was hand-written here because no
 * local Postgres was available to introspect at the time this was written —
 * run `pnpm --filter @careconnect/api db:pull` once Docker/Supabase are up
 * and diff the result against this file before trusting it further.
 */
import {
  type AnyPgColumn,
  bigint,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgSchema,
  pgTable,
  primaryKey,
  smallint,
  uniqueIndex,
  text,
  time,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type {
  AlertRuleHit,
  DashboardWidgetSetting,
  DiagnosisCode,
  PatientListQuery,
  PainPoint,
  SummaryChannel,
  TaskPriority,
  VisitHistory,
  VitalMeasure,
  VitalTargets,
} from '@careconnect/validation';
import type {
  CallRecordingStatus,
  CallRole,
  CallTranscriptStatus,
  TranscriptLanguage,
  ChatMessageKind,
  ChatThreadStatus,
  LabAnalyte,
  PreVisitSymptom,
  SoapDraftOutcome,
  VideoSignalKind,
} from '@careconnect/shared-types';

// ---- auth schema (Supabase-managed; only the columns we FK against) ----

const authSchema = pgSchema('auth');
export const authUsers = authSchema.table('users', {
  id: uuid('id').primaryKey(),
  // Used only to look up an existing user by phone/email when inviting
  // clinic staff — see ClinicModule. Not a source of truth for anything
  // else.
  phone: text('phone'),
  email: text('email'),
});

/**
 * Read-only reference to Supabase Auth's sessions. Deleting a user (or
 * signing out) removes their rows here, which is how SupabaseAuthGuard
 * notices a still-unexpired access token whose session has ended.
 */
export const authSessions = authSchema.table('sessions', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull(),
});

// ---- enums ----

export const genderEnum = pgEnum('gender', ['male', 'female', 'other']);
export const preferredLanguageEnum = pgEnum('preferred_language', [
  'en',
  'ur',
  'ur-Latn',
]);
export const familyRelationshipEnum = pgEnum('family_relationship', [
  'spouse',
  'child',
  'parent',
  'sibling',
  'other',
  // Added in 0007_specific_relationships.sql.
  'husband',
  'wife',
  'son',
  'daughter',
  'mother',
  'father',
]);
export const practitionerTypeEnum = pgEnum('practitioner_type', [
  'doctor',
  'dentist',
  'physiotherapist',
  'psychologist',
  'nutritionist',
  'homeopath',
  'lab_diagnostic',
]);
export const verificationStatusEnum = pgEnum('verification_status', [
  'unverified',
  'pending',
  'verified',
]);
export const appointmentSubjectTypeEnum = pgEnum('appointment_subject_type', [
  'self',
  'family_member',
]);
export const appointmentStatusEnum = pgEnum('appointment_status', [
  // 0072: booked in the app, holding its slot while the patient pays.
  'awaiting_payment',
  // Added in 0041_appointment_requests.sql: waiting for the clinic to accept.
  'requested',
  'booked',
  'checked_in',
  'completed',
  'cancelled',
  'no_show',
]);
// Same values as packages/shared-types VISIT_TYPE.
export const visitTypeEnum = pgEnum('visit_type', [
  'in_clinic',
  'video',
  'audio',
  'home',
]);
// Same values as packages/shared-types VISIT_STAGE. Added in 0043.
export const visitStageEnum = pgEnum('visit_stage', [
  'waiting',
  'vitals',
  'ready',
  'with_doctor',
  'billing',
]);

/** Where a doctor is right now at a branch (0045). */
export const doctorStatusEnum = pgEnum('doctor_status', [
  'available',
  'in_consult',
  'prayer_break',
  'running_late',
]);
export const waitlistStatusEnum = pgEnum('waitlist_status', [
  'waiting',
  'offered',
  'converted',
  'expired',
  'cancelled',
]);
// Same values as packages/shared-types CLINIC_STAFF_ROLE. The Postgres enum
// also still has 'assistant' (0016_assistant_role.sql; Postgres can't
// cheaply drop an enum value), but 0029_staff_roles_permissions.sql moved
// every assistant to nurse and nothing assigns it any more.
export const clinicStaffRoleEnum = pgEnum('clinic_staff_role', [
  'owner',
  'doctor',
  'junior_doctor',
  'nurse',
  'receptionist',
  'billing',
]);
export const clinicStaffStatusEnum = pgEnum('clinic_staff_status', [
  'invited',
  'active',
  'revoked',
]);
export const bloodGroupEnum = pgEnum('blood_group', [
  'A+',
  'A-',
  'B+',
  'B-',
  'AB+',
  'AB-',
  'O+',
  'O-',
]);
export const recordTypeEnum = pgEnum('record_type', [
  'prescription_photo',
  'lab_report',
  'other_document',
]);
export const recordSourceEnum = pgEnum('record_source', [
  'patient_upload',
  'clinic_push',
]);
export const verificationDocumentTypeEnum = pgEnum(
  'verification_document_type',
  ['cnic', 'degree', 'council_registration', 'other'],
);
export const auditActionEnum = pgEnum('audit_action', [
  'view',
  'create',
  'update',
  'delete',
  'export',
]);
export const notificationChannelEnum = pgEnum('notification_channel', [
  'sms',
  'whatsapp',
  'push',
  'in_app',
  'email',
]);
export const notificationStatusEnum = pgEnum('notification_status', [
  'queued',
  'sent',
  'delivered',
  'failed',
  // A scheduled email called off before it went (0079).
  'cancelled',
]);

// ---- identity ----

export const patientPayerEnum = pgEnum('patient_payer', [
  'self_pay',
  'sehat_card',
  'state_life',
  'jubilee',
  'efu',
  'adamjee',
  'other',
]);

export const patients = pgTable('patients', {
  // Same value as the patient's auth.users id, but deliberately no FK (see
  // 0026_account_deletion.sql): a patient who deletes their account is
  // anonymised and kept so the clinic's records stay, with no login left.
  id: uuid('id').primaryKey(),
  fullName: text('full_name').notNull(),
  gender: genderEnum('gender'),
  dob: date('dob'),
  preferredLanguage: preferredLanguageEnum('preferred_language')
    .notNull()
    .default('en'),
  email: text('email'),
  /** CC-10421: their CareConnect record number, from patient_mrn_seq (0032). */
  mrn: text('mrn')
    .notNull()
    .unique()
    .default(sql`'CC-' || nextval('patient_mrn_seq')`),
  /** CNIC, 00000-0000000-0. */
  nationalId: text('national_id'),
  /** Who pays: self-pay, Sehat Card or an insurer. */
  payer: patientPayerEnum('payer'),
  /** The household's city (family members live with their account holder). */
  city: text('city'),
  /**
   * Contact mobile, E.164 (+92...): reminders, the clinic's lists, the
   * duplicate check. Not a sign-in; that's email and password (0035).
   */
  phone: text('phone'),
  /** Who to call for them in an emergency (0069); both or neither. */
  emergencyContactName: text('emergency_contact_name'),
  emergencyContactPhone: text('emergency_contact_phone'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  /** Set when the patient deleted their account; personal details are wiped. */
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

export const practitioners = pgTable('practitioners', {
  id: uuid('id')
    .primaryKey()
    .references(() => authUsers.id, { onDelete: 'cascade' }),
  slug: text('slug').notNull().unique(),
  fullName: text('full_name').notNull(),
  gender: genderEnum('gender'),
  practitionerType: practitionerTypeEnum('practitioner_type').notNull(),
  councilRegistrationNo: text('council_registration_no').notNull(),
  verificationStatus: verificationStatusEnum('verification_status')
    .notNull()
    .default('unverified'),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  // Set by AdminService.reject — an unverified/pending profile stays
  // invisible in the directory either way; this is just why, for the
  // practitioner's and the next reviewer's benefit. Cleared on verify.
  verificationNote: text('verification_note'),
  bio: text('bio'),
  languages: text('languages').array().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * What admin verification actually checks against — see
 * 0020_verification_documents.sql's own doc comment. A signed URL, same
 * pattern as the patient vault, not a public bucket.
 */
export const practitionerVerificationDocuments = pgTable(
  'practitioner_verification_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    practitionerId: uuid('practitioner_id')
      .notNull()
      .references(() => practitioners.id, { onDelete: 'cascade' }),
    documentType: verificationDocumentTypeEnum('document_type').notNull(),
    filePath: text('file_path').notNull(),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('practitioner_verification_documents_practitioner_idx').on(
      t.practitionerId,
    ),
  ],
);

/**
 * Platform-operator allowlist — deliberately not a clinic_staff role or a
 * column on patients/practitioners: an admin isn't tied to any one
 * clinic or acting as a patient/doctor, they're reviewing the whole
 * directory. No self-serve way to join this table on purpose; the first
 * (and so far only) admin is granted with a direct database insert. See
 * AdminGuard for enforcement.
 */
export const platformAdmins = pgTable('platform_admins', {
  id: uuid('id')
    .primaryKey()
    .references(() => authUsers.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// Added in 0006_practitioner_reviews.sql. 0008_review_per_visit.sql briefly
// moved this to one-per-appointment; 0009_revert_review_per_visit.sql put it
// back to one-per-(practitioner,patient) — a resubmission updates the
// patient's existing review rather than creating a second one.
export const practitionerReviews = pgTable(
  'practitioner_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    practitionerId: uuid('practitioner_id')
      .notNull()
      .references(() => practitioners.id, { onDelete: 'cascade' }),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    rating: smallint('rating').notNull(),
    comment: text('comment'),
    // Reversible moderation, never a delete — see review_reports below and
    // 0019_review_moderation.sql.
    hidden: boolean('hidden').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('practitioner_reviews_practitioner_idx').on(t.practitionerId),
    unique().on(t.practitionerId, t.patientId),
  ],
);

/**
 * A practitioner reporting a review of themselves — the mechanism a real
 * moderation *policy* (what's reportable, who moderates, SLA — an open
 * business question per the product doc, not decided here) would need
 * either way. Reviewed by a platform admin via AdminModule.
 */
export const reviewReports = pgTable(
  'review_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reviewId: uuid('review_id')
      .notNull()
      .references(() => practitionerReviews.id, { onDelete: 'cascade' }),
    reportedBy: uuid('reported_by')
      .notNull()
      .references(() => practitioners.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('review_reports_review_idx').on(t.reviewId)],
);

export const familyMembers = pgTable(
  'family_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    fullName: text('full_name').notNull(),
    relationship: familyRelationshipEnum('relationship').notNull(),
    dob: date('dob'),
    gender: genderEnum('gender'),
    /** Their own CC-##### (same sequence as patients'). */
    mrn: text('mrn')
      .notNull()
      .unique()
      .default(sql`'CC-' || nextval('patient_mrn_seq')`),
    /** B-Form (a child) or CNIC, 00000-0000000-0. */
    nationalId: text('national_id'),
    payer: patientPayerEnum('payer'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('family_members_patient_id_idx').on(t.patientId)],
);

export const patientAcuityEnum = pgEnum('patient_acuity', [
  'high',
  'medium',
  'low',
]);

/**
 * A practice's own record of a patient (or one of their family members):
 * acuity, primary doctor, discharged. One per organisation, shared by its
 * branches; no row means nothing set yet. Status is worked out from this
 * and their visits (see ClinicService.patientCare).
 */
export const practicePatients = pgTable(
  'practice_patients',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    familyMemberId: uuid('family_member_id').references(
      () => familyMembers.id,
      { onDelete: 'cascade' },
    ),
    acuity: patientAcuityEnum('acuity'),
    primaryDoctorId: uuid('primary_doctor_id').references(
      () => practitioners.id,
      { onDelete: 'set null' },
    ),
    dischargedAt: timestamp('discharged_at', { withTimezone: true }),
    /** Set when the clinic added them (Add patient): the first branch that did. Every one: practicePatientBranches. */
    registeredBranchId: uuid('registered_branch_id').references(
      () => clinics.id,
      { onDelete: 'set null' },
    ),
    registeredBy: uuid('registered_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    registeredAt: timestamp('registered_at', { withTimezone: true }),
    /** The patient's own vital target ranges (0049), by measure. */
    vitalTargets: jsonb('vital_targets').$type<VitalTargets>(),
    updatedBy: uuid('updated_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('practice_patients_subject_unique')
      .on(t.organisationId, t.patientId, t.familyMemberId)
      .nullsNotDistinct(),
    index('practice_patients_primary_doctor_idx').on(t.primaryDoctorId),
  ],
);

/** The branches that added this patient (0048), so they're on each one's list before a visit there. */
export const practicePatientBranches = pgTable(
  'practice_patient_branches',
  {
    practicePatientId: uuid('practice_patient_id')
      .notNull()
      .references(() => practicePatients.id, { onDelete: 'cascade' }),
    clinicId: uuid('branch_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    addedBy: uuid('added_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    addedAt: timestamp('added_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.practicePatientId, t.clinicId] }),
    index('practice_patient_branches_branch_idx').on(t.clinicId),
  ],
);

/**
 * One record merged into another inside a practice (see
 * PatientMergeService): the clinic shows the kept one, with both
 * histories. Undone when undoneAt is set; nothing moves between accounts.
 */
export const practicePatientMerges = pgTable('practice_patient_merges', {
  id: uuid('id').primaryKey().defaultRandom(),
  organisationId: uuid('organisation_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  keptPatientId: uuid('kept_patient_id')
    .notNull()
    .references(() => patients.id, { onDelete: 'cascade' }),
  keptFamilyMemberId: uuid('kept_family_member_id').references(
    () => familyMembers.id,
    { onDelete: 'cascade' },
  ),
  mergedPatientId: uuid('merged_patient_id')
    .notNull()
    .references(() => patients.id, { onDelete: 'cascade' }),
  mergedFamilyMemberId: uuid('merged_family_member_id').references(
    () => familyMembers.id,
    { onDelete: 'cascade' },
  ),
  mergedBy: uuid('merged_by').references(() => authUsers.id, {
    onDelete: 'set null',
  }),
  mergedAt: timestamp('merged_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  undoneBy: uuid('undone_by').references(() => authUsers.id, {
    onDelete: 'set null',
  }),
  undoneAt: timestamp('undone_at', { withTimezone: true }),
});

/** A staff member's starred patients at a practice (the plan's favourites). */
export const staffPatientFavorites = pgTable(
  'staff_patient_favorites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    familyMemberId: uuid('family_member_id').references(
      () => familyMembers.id,
      { onDelete: 'cascade' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('staff_patient_favorites_unique')
      .on(t.userId, t.organisationId, t.patientId, t.familyMemberId)
      .nullsNotDistinct(),
  ],
);

/** A pair staff said are different people; subjectA < subjectB, as "patientId:familyMemberId". */
export const practiceDuplicateDismissals = pgTable(
  'practice_duplicate_dismissals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    subjectA: text('subject_a').notNull(),
    subjectB: text('subject_b').notNull(),
    dismissedBy: uuid('dismissed_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('practice_duplicate_dismissals_unique').on(
      t.organisationId,
      t.subjectA,
      t.subjectB,
    ),
  ],
);

// ---- directory ----

export const specialties = pgTable('specialties', {
  id: uuid('id').primaryKey().defaultRandom(),
  nameEn: text('name_en').notNull(),
  nameUr: text('name_ur'),
  practitionerType: practitionerTypeEnum('practitioner_type').notNull(),
  // Human-readable public-directory URL identifier (0022_specialty_slug.sql)
  // — plain lowercase-dashed name_en, no random suffix like
  // practitioners/clinics get, since this is a small curated table rather
  // than user-entered content.
  slug: text('slug').notNull().unique(),
});

export const practitionerSpecialties = pgTable(
  'practitioner_specialties',
  {
    practitionerId: uuid('practitioner_id')
      .notNull()
      .references(() => practitioners.id, { onDelete: 'cascade' }),
    specialtyId: uuid('specialty_id')
      .notNull()
      .references(() => specialties.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.practitionerId, t.specialtyId] })],
);

// Who runs a practice, lab, pharmacy or the platform itself; each has
// branches (physical locations). See 0027_organisations.sql.
export const organisationTypeEnum = pgEnum('organisation_type', [
  'clinic',
  'lab',
  'pharmacy',
  'platform',
]);

export const organisations = pgTable(
  'organisations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: organisationTypeEnum('type').notNull(),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    /** Required for a clinic practice; labs, pharmacies and the platform have none. */
    ownerPractitionerId: uuid('owner_practitioner_id').references(
      () => practitioners.id,
      { onDelete: 'cascade' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('organisations_owner_idx').on(t.ownerPractitionerId),
    index('organisations_type_idx').on(t.type),
  ],
);

/**
 * An organisation's security switches (Team & access → Security). No row
 * means the defaults, everything on — read through SecuritySettingsService.
 */
export const organisationSettings = pgTable('organisation_settings', {
  organisationId: uuid('organisation_id')
    .primaryKey()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  maskPatientIdentifiers: boolean('mask_patient_identifiers')
    .notNull()
    .default(true),
  autoLockIdle: boolean('auto_lock_idle').notNull().default(true),
  recordingConsentPrompt: boolean('recording_consent_prompt')
    .notNull()
    .default(true),
  /** Staff need an authenticator code on devices they haven't verified in 30 days. */
  requireSecondStep: boolean('require_second_step').notNull().default(false),
  /** Alert on vitals outside the patient's targets or the usual ranges (0062). */
  alertOutsideRange: boolean('alert_outside_range').notNull().default(true),
  updatedBy: uuid('updated_by').references(() => authUsers.id, {
    onDelete: 'set null',
  }),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** A Patients page search a staff member kept under a name, at one branch (0066). */
export const savedPatientSearches = pgTable(
  'saved_patient_searches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    branchId: uuid('branch_id')
      .notNull()
      .references((): AnyPgColumn => clinics.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    query: jsonb('query').$type<PatientListQuery>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('saved_patient_searches_user_idx').on(t.userId, t.branchId)],
);

/** Something for one of a branch's staff to do by a day (0065). */
export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    branchId: uuid('branch_id')
      .notNull()
      .references((): AnyPgColumn => clinics.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    details: text('details'),
    priority: text('priority').$type<TaskPriority>().notNull(),
    /** A day in Pakistan. */
    dueOn: date('due_on').notNull(),
    /** Null once their account is deleted. */
    assignedTo: uuid('assigned_to').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    patientId: uuid('patient_id').references((): AnyPgColumn => patients.id, {
      onDelete: 'cascade',
    }),
    familyMemberId: uuid('family_member_id').references(
      (): AnyPgColumn => familyMembers.id,
      { onDelete: 'cascade' },
    ),
    createdBy: uuid('created_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    doneAt: timestamp('done_at', { withTimezone: true }),
    doneBy: uuid('done_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [
    index('tasks_assignee_idx').on(t.branchId, t.assignedTo),
    index('tasks_creator_idx').on(t.branchId, t.createdBy),
    index('tasks_patient_idx')
      .on(t.patientId)
      .where(sql`patient_id is not null`),
  ],
);

/** Which dashboard widgets each staff member sees, in their order (0064). Their own, at every branch. */
export const staffDashboards = pgTable('staff_dashboards', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => authUsers.id, { onDelete: 'cascade' }),
  widgets: jsonb('widgets').$type<DashboardWidgetSetting[]>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * A branch: one physical location of an organisation. The API serves only
 * clinic organisations so far, so it keeps calling a branch a "clinic"
 * (`clinics`, `clinicId`, `clinicStaff`) while the tables and columns are
 * `branches`, `branch_id` and `branch_staff`.
 */
export const clinics = pgTable(
  'branches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    city: text('city').notNull(),
    area: text('area').notNull(),
    address: text('address').notNull(),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    phone: text('phone'),
    quietStart: time('quiet_start'),
    quietEnd: time('quiet_end'),
    /** AI notes beside the call: off until the owner turns them on (0083). */
    aiNotesEnabled: boolean('ai_notes_enabled').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('branches_organisation_idx').on(t.organisationId),
    index('branches_city_area_idx').on(t.city, t.area),
  ],
);
export const branches = clinics;

/**
 * The key in a branch's waiting-room TV link (0046). Its own table, not a
 * column on branches, which anyone can read.
 */
export const branchTvLinks = pgTable('branch_tv_links', {
  clinicId: uuid('branch_id')
    .primaryKey()
    .references(() => clinics.id, { onDelete: 'cascade' }),
  accessKey: uuid('access_key').notNull().unique().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const practitionerClinic = pgTable(
  'practitioner_clinic',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    practitionerId: uuid('practitioner_id')
      .notNull()
      .references(() => practitioners.id, { onDelete: 'cascade' }),
    clinicId: uuid('branch_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    consultationFee: numeric('consultation_fee', {
      precision: 10,
      scale: 2,
    }).notNull(),
    slotLengthMinutes: integer('slot_length_minutes').notNull(),
    dailyPatientCap: integer('daily_patient_cap'),
    timings: jsonb('timings').notNull().default({}),
    // Weekly breaks (0038): [{ label, days, start, end }].
    breaks: jsonb('breaks').notNull().default([]),
    isActive: boolean('is_active').notNull().default(true),
    // Added in 0002_cancellation_window.sql.
    cancellationWindowHours: integer('cancellation_window_hours')
      .notNull()
      .default(24),
    // Added in 0041: patients' own bookings wait for the clinic to accept.
    requiresApproval: boolean('requires_approval').notNull().default(false),
    // Added in 0044: the A in token "A-012", one letter per doctor at a
    // branch (a trigger picks it on insert).
    tokenPrefix: text('token_prefix'),
    // Added in 0045: where the doctor is right now. Minutes: how late, or
    // back from the prayer break in how long. "In consult" follows the board.
    status: doctorStatusEnum('status').notNull().default('available'),
    statusMinutes: integer('status_minutes'),
    statusChangedAt: timestamp('status_changed_at', { withTimezone: true }),
    // The last "running late" message to this doctor's patients.
    delayNotifiedAt: timestamp('delay_notified_at', { withTimezone: true }),
    delayNotifiedMinutes: integer('delay_notified_minutes'),
  },
  (t) => [
    unique('practitioner_clinic_practitioner_id_clinic_id_unique').on(
      t.practitionerId,
      t.clinicId,
    ),
    index('practitioner_clinic_clinic_idx').on(t.clinicId),
    index('practitioner_clinic_practitioner_idx').on(t.practitionerId),
  ],
);

/**
 * The visit types a doctor offers at a branch, each at its own fee. None
 * at all (a row saved before 0038 by the seed, say) means in-clinic only
 * at practitioner_clinic.consultation_fee, which otherwise holds the
 * lowest of these fees.
 */
export const practiceVisitTypes = pgTable(
  'practice_visit_types',
  {
    practitionerClinicId: uuid('practitioner_clinic_id')
      .notNull()
      .references(() => practitionerClinic.id, { onDelete: 'cascade' }),
    visitType: visitTypeEnum('visit_type').notNull(),
    fee: numeric('fee', { precision: 10, scale: 2 }).notNull(),
    /** 0073: paid in the app when it's booked there. */
    prepay: boolean('prepay').notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.practitionerClinicId, t.visitType] })],
);

/** The patient's answers before a visit (0067), one form per appointment. */
export const preVisitForms = pgTable('pre_visit_forms', {
  appointmentId: uuid('appointment_id')
    .primaryKey()
    .references(() => appointments.id, { onDelete: 'cascade' }),
  symptoms: text('symptoms').array().$type<PreVisitSymptom[]>().notNull(),
  otherSymptoms: text('other_symptoms'),
  seenBefore: boolean('seen_before').notNull(),
  discuss: text('discuss'),
  longTermConditions: text('long_term_conditions'),
  medicines: text('medicines'),
  allergies: text('allergies'),
  submittedAt: timestamp('submitted_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** One-off blocks in a doctor's diary at a branch (0038). */
export const scheduleBlocks = pgTable(
  'schedule_blocks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    practitionerId: uuid('practitioner_id')
      .notNull()
      .references(() => practitioners.id, { onDelete: 'cascade' }),
    clinicId: uuid('branch_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    reason: text('reason').notNull(),
    createdBy: uuid('created_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('schedule_blocks_practitioner_idx').on(
      t.practitionerId,
      t.clinicId,
      t.startsAt,
    ),
  ],
);

export const practitionerLeave = pgTable(
  'practitioner_leave',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    practitionerId: uuid('practitioner_id')
      .notNull()
      .references(() => practitioners.id, { onDelete: 'cascade' }),
    clinicId: uuid('branch_id').references(() => clinics.id, {
      onDelete: 'cascade',
    }),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on').notNull(),
    reason: text('reason'),
  },
  (t) => [index('practitioner_leave_practitioner_idx').on(t.practitionerId)],
);

// ---- booking ----

export const appointments = pgTable(
  'appointments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    subjectType: appointmentSubjectTypeEnum('subject_type')
      .notNull()
      .default('self'),
    familyMemberId: uuid('family_member_id').references(
      () => familyMembers.id,
      {
        onDelete: 'set null',
      },
    ),
    practitionerId: uuid('practitioner_id')
      .notNull()
      .references(() => practitioners.id, { onDelete: 'cascade' }),
    clinicId: uuid('branch_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    scheduledStart: timestamp('scheduled_start', {
      withTimezone: true,
    }).notNull(),
    scheduledEnd: timestamp('scheduled_end', { withTimezone: true }).notNull(),
    status: appointmentStatusEnum('status').notNull().default('booked'),
    // 0038: how the visit happens, the fee quoted at booking (null before
    // 0038) and, for a home visit, the address.
    visitType: visitTypeEnum('visit_type').notNull().default('in_clinic'),
    fee: numeric('fee', { precision: 10, scale: 2 }),
    visitAddress: text('visit_address'),
    // Added in 0041: why the patient is coming.
    reason: text('reason'),
    // Added in 0043: where a checked-in patient is in the clinic, and since
    // when. A trigger keeps both: set on check-in, cleared on leaving it.
    visitStage: visitStageEnum('visit_stage'),
    stageChangedAt: timestamp('stage_changed_at', { withTimezone: true }),
    // Added in 0044, from check-in: 12 in "A-012" (a trigger issues it),
    // quick triage flags, consent, and who pays and when.
    tokenNumber: integer('token_number'),
    triageFlags: text('triage_flags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    consentedAt: timestamp('consented_at', { withTimezone: true }),
    payer: patientPayerEnum('payer'),
    collectPayment: text('collect_payment').$type<
      'after_consult' | 'advance'
    >(),
    bookedByUserId: uuid('booked_by_user_id').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    cancellationReason: text('cancellation_reason'),
    cancelledByUserId: uuid('cancelled_by_user_id').references(
      () => authUsers.id,
      {
        onDelete: 'set null',
      },
    ),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    /** 0073: awaiting_payment holds the slot until then. */
    paymentDueAt: timestamp('payment_due_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('appointments_clinic_start_idx').on(t.clinicId, t.scheduledStart),
    index('appointments_practitioner_start_idx').on(
      t.practitionerId,
      t.scheduledStart,
    ),
    index('appointments_patient_idx').on(t.patientId),
  ],
);

export const waitlistEntries = pgTable(
  'waitlist_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    subjectType: appointmentSubjectTypeEnum('subject_type')
      .notNull()
      .default('self'),
    familyMemberId: uuid('family_member_id').references(
      () => familyMembers.id,
      {
        onDelete: 'set null',
      },
    ),
    practitionerId: uuid('practitioner_id')
      .notNull()
      .references(() => practitioners.id, { onDelete: 'cascade' }),
    clinicId: uuid('branch_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    requestedDate: date('requested_date').notNull(),
    status: waitlistStatusEnum('status').notNull().default('waiting'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('waitlist_queue_idx').on(
      t.practitionerId,
      t.clinicId,
      t.requestedDate,
      t.status,
      t.createdAt,
    ),
    index('waitlist_patient_idx').on(t.patientId),
  ],
);

// ---- clinical boundary (isolated table — see ClinicalModule) ----

export const clinicalNotes = pgTable(
  'clinical_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    appointmentId: uuid('appointment_id')
      .notNull()
      .unique()
      .references(() => appointments.id, { onDelete: 'cascade' }),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    practitionerId: uuid('practitioner_id')
      .notNull()
      .references(() => practitioners.id, { onDelete: 'cascade' }),
    notes: text('notes').notNull(),
    diagnosis: text('diagnosis'),
    /** ICD-10, with each title as it was when picked (0061). */
    diagnosisCodes: jsonb('diagnosis_codes')
      .$type<DiagnosisCode[]>()
      .notNull()
      .default([]),
    /** The pain map (0061). */
    painPoints: jsonb('pain_points').$type<PainPoint[]>().notNull().default([]),
    /** History of present illness, as picked (0059). */
    history: jsonb('history')
      .$type<VisitHistory>()
      .notNull()
      .default({ symptoms: [], onset: null, timing: [] }),
    /** Goes up with each change to the note itself, not its prescription. */
    revision: integer('revision').notNull().default(1),
    /** Null while a draft. Once set, a trigger refuses changes to the note. */
    signedAt: timestamp('signed_at', { withTimezone: true }),
    signedBy: uuid('signed_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdBy: uuid('created_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    /** Who saved the current prescription (null on notes from before 0030). */
    prescribedBy: uuid('prescribed_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    /** Written without "Sign without co-sign": hidden from the patient until the owner co-signs. */
    prescriptionAwaitingCosign: boolean('prescription_awaiting_cosign')
      .notNull()
      .default(false),
    prescriptionCosignedBy: uuid('prescription_cosigned_by').references(
      () => authUsers.id,
      { onDelete: 'set null' },
    ),
    prescriptionCosignedAt: timestamp('prescription_cosigned_at', {
      withTimezone: true,
    }),
    /** Sent back by the owner with a reason (0062); still awaiting a co-sign. */
    prescriptionReturnedAt: timestamp('prescription_returned_at', {
      withTimezone: true,
    }),
    prescriptionReturnedBy: uuid('prescription_returned_by').references(
      () => authUsers.id,
      { onDelete: 'set null' },
    ),
    prescriptionReturnReason: text('prescription_return_reason'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('clinical_notes_patient_idx').on(t.patientId),
    index('clinical_notes_practitioner_idx').on(t.practitionerId),
  ],
);

/**
 * A structured line item on a visit's prescription — the "Rx pad" from the
 * product doc/journeys, alongside (not replacing) clinical_notes' free-text
 * notes/diagnosis. One clinical note has zero or more of these; saving a
 * prescription replaces the whole set for that note (see
 * ClinicalService.savePrescription) rather than editing lines individually,
 * so there's no per-item update/delete route. Same table-isolation
 * boundary as clinical_notes — never touched outside ClinicalService.
 */
export const prescriptionItems = pgTable(
  'prescription_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinicalNoteId: uuid('clinical_note_id')
      .notNull()
      .references(() => clinicalNotes.id, { onDelete: 'cascade' }),
    drugName: text('drug_name').notNull(),
    dosage: text('dosage'),
    frequency: text('frequency'),
    duration: text('duration'),
    instructions: text('instructions'),
    /** Directions in Urdu, as the prescriber approved them (0061). */
    directionsUr: text('directions_ur'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('prescription_items_note_idx').on(t.clinicalNoteId)],
);

// ---- clinic RBAC ----

/** Staff at a branch (table branch_staff); see `clinics` on the naming. */
export const clinicStaff = pgTable(
  'branch_staff',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinicId: uuid('branch_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    role: clinicStaffRoleEnum('role').notNull(),
    status: clinicStaffStatusEnum('status').notNull().default('invited'),
    invitedBy: uuid('invited_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    // Set from the invite form at invite time. Only actually displayed for
    // a role with no practitioners row to resolve a real name from
    // (receptionist/assistant) — see ClinicService.listStaff's coalesce.
    fullName: text('full_name'),
    revokedPermissions: text('revoked_permissions')
      .array()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('clinic_staff_clinic_id_user_id_unique').on(t.clinicId, t.userId),
    index('clinic_staff_user_idx').on(t.userId),
    index('clinic_staff_clinic_idx').on(t.clinicId),
  ],
);

/**
 * "A junior doctor sees the patients assigned to them, not the whole
 * practice" (product doc 3.5 / journeys.html's junior-doctor track) — the
 * owner explicitly assigns a patient (or one specific family member) to a
 * junior doctor; everything clinical ClinicService/ClinicalService expose
 * to a junior_doctor caller is filtered through this table. Owner and
 * receptionist are never scoped by it — this only narrows junior_doctor.
 */
export const patientAssignments = pgTable(
  'patient_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinicId: uuid('branch_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    juniorDoctorUserId: uuid('junior_doctor_user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    subjectType: appointmentSubjectTypeEnum('subject_type')
      .notNull()
      .default('self'),
    familyMemberId: uuid('family_member_id').references(
      () => familyMembers.id,
      { onDelete: 'cascade' },
    ),
    assignedBy: uuid('assigned_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('patient_assignments_lookup_idx').on(
      t.clinicId,
      t.juniorDoctorUserId,
      t.patientId,
    ),
  ],
);

/**
 * Pre-consult vitals (journeys.html's "Assistant" track, step 01): blood
 * pressure/pulse/weight/temperature taken before the doctor's consultation,
 * attributed to whoever recorded them (owner or an assigned junior_doctor).
 * One row per appointment — 'save vitals' is a single action in the
 * product doc, not an editable log, so this is an upsert target, not an
 * append-only series. All four measurements are individually optional (a
 * busy pre-consult check may not always get all four), but the API
 * requires at least one.
 */
export const vitals = pgTable('vitals', {
  id: uuid('id').primaryKey().defaultRandom(),
  appointmentId: uuid('appointment_id')
    .notNull()
    .unique()
    .references(() => appointments.id, { onDelete: 'cascade' }),
  systolicMmhg: smallint('systolic_mmhg'),
  diastolicMmhg: smallint('diastolic_mmhg'),
  pulseBpm: smallint('pulse_bpm'),
  weightKg: numeric('weight_kg', { precision: 5, scale: 2 }),
  temperatureF: numeric('temperature_f', { precision: 4, scale: 1 }),
  /** 0049: blood glucose and oxygen saturation. */
  glucoseMgDl: smallint('glucose_mg_dl'),
  spo2Percent: smallint('spo2_percent'),
  recordedBy: uuid('recorded_by').references(() => authUsers.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** One reading of a vitals check that was out of range: what an alert says. */
export interface OutOfRangeReading {
  measure: VitalMeasure;
  value: number;
  flag: 'high' | 'low';
}

/**
 * A high-acuity alert (0052): a visit's vitals out of the patient's
 * targets or the usual ranges, or one of the practice's own rules met
 * (0062). Open on the Today page until a clinician acknowledges it. On the
 * record the visit shows on (merges followed). About either a visit or a
 * medicine whose doses aren't being checked off.
 */
export const vitalAlerts = pgTable('vital_alerts', {
  id: uuid('id').primaryKey().defaultRandom(),
  organisationId: uuid('organisation_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  branchId: uuid('branch_id')
    .notNull()
    .references(() => clinics.id, { onDelete: 'cascade' }),
  appointmentId: uuid('appointment_id')
    .unique()
    .references(() => appointments.id, { onDelete: 'cascade' }),
  medicationId: uuid('medication_id').references(
    (): AnyPgColumn => medications.id,
    { onDelete: 'cascade' },
  ),
  /** The first due day with nothing checked off. */
  missedSince: date('missed_since'),
  /** Red flags on this visit's pre-visit form (0068). */
  preVisitAppointmentId: uuid('pre_visit_appointment_id')
    .unique()
    .references(() => preVisitForms.appointmentId, { onDelete: 'cascade' }),
  patientId: uuid('patient_id')
    .notNull()
    .references(() => patients.id, { onDelete: 'cascade' }),
  familyMemberId: uuid('family_member_id').references(() => familyMembers.id, {
    onDelete: 'cascade',
  }),
  /** The practice's rules that were met, as they stood then, or the red flags. */
  ruleHits: jsonb('rule_hits').$type<AlertRuleHit[]>().notNull().default([]),
  readings: jsonb('readings').$type<OutOfRangeReading[]>().notNull(),
  raisedAt: timestamp('raised_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
  acknowledgedBy: uuid('acknowledged_by').references(() => authUsers.id, {
    onDelete: 'set null',
  }),
  acknowledgeNote: text('acknowledge_note'),
});

/** A practice's own alert rule (0062); see alertRuleSchema for what each kind uses. */
export const alertRules = pgTable(
  'alert_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    kind: text('kind')
      .$type<'reading' | 'weight_gain' | 'missed_doses'>()
      .notNull(),
    measure: text('measure').$type<VitalMeasure>(),
    direction: text('direction').$type<'above' | 'below'>(),
    checks: smallint('checks'),
    adultsOnly: boolean('adults_only'),
    threshold: numeric('threshold', { precision: 6, scale: 2 }),
    days: smallint('days'),
    enabled: boolean('enabled').notNull().default(true),
    createdBy: uuid('created_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('alert_rules_organisation_idx').on(t.organisationId)],
);

/** How one channel's last message about a visit summary went. */
export interface SummaryDelivery {
  status: 'sent' | 'failed';
  error?: string;
  at: string;
}

/** What the patient was sent after a visit (0062): the rest is read from the note. */
export const visitSummaries = pgTable('visit_summaries', {
  id: uuid('id').primaryKey().defaultRandom(),
  appointmentId: uuid('appointment_id')
    .notNull()
    .unique()
    .references(() => appointments.id, { onDelete: 'cascade' }),
  advice: text('advice'),
  followUpOn: date('follow_up_on'),
  token: text('token').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  failedAttempts: smallint('failed_attempts').notNull().default(0),
  deliveries: jsonb('deliveries')
    .$type<Partial<Record<SummaryChannel, SummaryDelivery>>>()
    .notNull()
    .default({}),
  sentBy: uuid('sent_by').references(() => authUsers.id, {
    onDelete: 'set null',
  }),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  openedAt: timestamp('opened_at', { withTimezone: true }),
});

// Same values as packages/shared-types MEDICATION_FREQUENCY / MEDICATION_TIMING (0050).
export const medicationFrequencyEnum = pgEnum('medication_frequency', [
  'daily',
  'specific_days',
  'as_needed',
]);
export const medicationTimingEnum = pgEnum('medication_timing', [
  'before_meal',
  'with_meal',
  'after_meal',
  'empty_stomach',
  'bedtime',
]);

/**
 * A patient's medicines as a practice keeps them (0050): added and stopped
 * by its clinical staff, checked off by the patient at home
 * (medicationDoses). Per organisation, like practicePatients.
 */
export const medications = pgTable(
  'medications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    branchId: uuid('branch_id').references(() => clinics.id, {
      onDelete: 'set null',
    }),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    familyMemberId: uuid('family_member_id').references(
      () => familyMembers.id,
      { onDelete: 'cascade' },
    ),
    drugName: text('drug_name').notNull(),
    dose: text('dose'),
    frequency: medicationFrequencyEnum('frequency').notNull(),
    /** Doses a day it's due; null for as_needed. */
    timesPerDay: smallint('times_per_day'),
    /** Weekdays it's due, 0 = Sunday; only for specific_days. */
    days: smallint('days').array(),
    timing: medicationTimingEnum('timing'),
    startDate: date('start_date').notNull(),
    endDate: date('end_date'),
    addedBy: uuid('added_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    stoppedAt: timestamp('stopped_at', { withTimezone: true }),
    stoppedBy: uuid('stopped_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    stopReason: text('stop_reason'),
    /** Added by someone whose prescriptions need a co-sign: hidden from the patient until a doctor confirms it (0063). */
    awaitingConfirmation: boolean('awaiting_confirmation')
      .notNull()
      .default(false),
    confirmedBy: uuid('confirmed_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  },
  (t) => [
    index('medications_subject_idx').on(t.patientId, t.familyMemberId),
    index('medications_organisation_idx').on(t.organisationId),
  ],
);

/** A dose checked off: the clinic-local day it was due and which of that day's doses. */
export const medicationDoses = pgTable(
  'medication_doses',
  {
    medicationId: uuid('medication_id')
      .notNull()
      .references(() => medications.id, { onDelete: 'cascade' }),
    dueOn: date('due_on').notNull(),
    slot: smallint('slot').notNull(),
    takenAt: timestamp('taken_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    recordedBy: uuid('recorded_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [primaryKey({ columns: [t.medicationId, t.dueOn, t.slot] })],
);

/** What the patient had left when they last counted (0069); one reminder per count. */
export const medicationSupplies = pgTable(
  'medication_supplies',
  {
    medicationId: uuid('medication_id')
      .primaryKey()
      .references(() => medications.id, { onDelete: 'cascade' }),
    /** Who counted, and so who is reminded. */
    accountId: uuid('account_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    unitsLeft: numeric('units_left', {
      precision: 6,
      scale: 1,
      mode: 'number',
    }).notNull(),
    unitsPerDose: numeric('units_per_dose', {
      precision: 4,
      scale: 1,
      mode: 'number',
    }).notNull(),
    countedOn: date('counted_on').notNull(),
    /** That day's doses still to come when they counted. */
    dosesLeftThatDay: smallint('doses_left_that_day').notNull(),
    /** "Running low" sent (5 days ahead). */
    remindedAt: timestamp('reminded_at', { withTimezone: true }),
    /** "Runs out tomorrow" sent (0078). */
    lastDayRemindedAt: timestamp('last_day_reminded_at', {
      withTimezone: true,
    }),
  },
  (t) => [index('medication_supplies_account_idx').on(t.accountId)],
);

// ---- lab reports (0069) ----

/** Typed in by the clinic from the lab's printout. Per organisation, like medications. */
export const labReports = pgTable(
  'lab_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    branchId: uuid('branch_id').references(() => clinics.id, {
      onDelete: 'set null',
    }),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    familyMemberId: uuid('family_member_id').references(
      () => familyMembers.id,
      { onDelete: 'cascade' },
    ),
    testName: text('test_name').notNull(),
    labName: text('lab_name'),
    reportedOn: date('reported_on').notNull(),
    note: text('note'),
    createdBy: uuid('created_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('lab_reports_subject_idx').on(t.patientId, t.familyMemberId),
    index('lab_reports_organisation_idx').on(t.organisationId),
  ],
);

export const labResults = pgTable(
  'lab_results',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reportId: uuid('report_id')
      .notNull()
      .references(() => labReports.id, { onDelete: 'cascade' }),
    sortOrder: smallint('sort_order').notNull(),
    section: text('section'),
    analyte: text('analyte').$type<LabAnalyte>(),
    name: text('name').notNull(),
    /** As printed: "13.2", "Negative", "<5". */
    value: text('value').notNull(),
    unit: text('unit'),
    /** The lab's own printed range. */
    refLow: doublePrecision('ref_low'),
    refHigh: doublePrecision('ref_high'),
    refText: text('ref_text'),
    abnormal: boolean('abnormal').notNull().default(false),
  },
  (t) => [index('lab_results_report_idx').on(t.reportId, t.sortOrder)],
);

/** What a patient wants messages about, and how (0069). No row: everything on. */
export const notificationPreferences = pgTable('notification_preferences', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => authUsers.id, { onDelete: 'cascade' }),
  appointmentReminders: boolean('appointment_reminders')
    .notNull()
    .default(true),
  medicineReminders: boolean('medicine_reminders').notNull().default(true),
  labResults: boolean('lab_results').notNull().default(true),
  sms: boolean('sms').notNull().default(true),
  whatsapp: boolean('whatsapp').notNull().default(true),
  email: boolean('email').notNull().default(true),
  quietStart: time('quiet_start'),
  quietEnd: time('quiet_end'),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ---- billing (0053) ----

export const serviceCategoryEnum = pgEnum('service_category', [
  'consultation',
  'procedure',
  'lab',
  'imaging',
  'other',
]);
export const paymentMethodEnum = pgEnum('payment_method', [
  'cash',
  'jazzcash',
  'easypaisa',
  'card',
]);

/** The practice's price list: what the desk can add to a visit's invoice. */
export const billableServices = pgTable('billable_services', {
  id: uuid('id').primaryKey().defaultRandom(),
  organisationId: uuid('organisation_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  category: serviceCategoryEnum('category').notNull(),
  price: integer('price').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const discountPresets = pgTable('discount_presets', {
  id: uuid('id').primaryKey().defaultRandom(),
  organisationId: uuid('organisation_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  percent: smallint('percent').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** The share of a category a payer pays; no row means none. */
export const payerCoverRules = pgTable(
  'payer_cover_rules',
  {
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    payer: patientPayerEnum('payer').notNull(),
    category: serviceCategoryEnum('category').notNull(),
    percent: smallint('percent').notNull(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.payer, t.category] })],
);

/** One per visit. `number` is issued by a trigger (INV-<number>). */
export const invoices = pgTable('invoices', {
  id: uuid('id').primaryKey().defaultRandom(),
  organisationId: uuid('organisation_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  clinicId: uuid('branch_id')
    .notNull()
    .references(() => clinics.id, { onDelete: 'cascade' }),
  appointmentId: uuid('appointment_id')
    .notNull()
    .unique()
    .references(() => appointments.id, { onDelete: 'cascade' }),
  number: integer('number').notNull().default(0),
  payer: patientPayerEnum('payer').notNull().default('self_pay'),
  discountName: text('discount_name'),
  discountPercent: smallint('discount_percent').notNull().default(0),
  /** 0070: the desk finished the visit and left the balance to pay in the app. */
  sentToPatientAt: timestamp('sent_to_patient_at', { withTimezone: true }),
  sentToPatientBy: uuid('sent_to_patient_by').references(() => authUsers.id, {
    onDelete: 'set null',
  }),
  /** The payer's reference for the cover (a Sehat Card check); copied to the claim. */
  payerReference: text('payer_reference'),
  createdBy: uuid('created_by').references(() => authUsers.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const invoiceItems = pgTable(
  'invoice_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    serviceId: uuid('service_id').references(() => billableServices.id, {
      onDelete: 'set null',
    }),
    isVisitFee: boolean('is_visit_fee').notNull().default(false),
    description: text('description').notNull(),
    category: serviceCategoryEnum('category').notNull(),
    price: integer('price').notNull(),
    coverPercent: smallint('cover_percent').notNull().default(0),
    addedBy: uuid('added_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('invoice_items_invoice_idx').on(t.invoiceId)],
);

/** `number` is issued by a trigger (RCP-<number>). */
export const invoicePayments = pgTable(
  'invoice_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    number: integer('number').notNull().default(0),
    amount: integer('amount').notNull(),
    method: paymentMethodEnum('method').notNull(),
    cashReceived: integer('cash_received'),
    // 0054: the POS slip's approval code, or the wallet's transaction id.
    reference: text('reference'),
    /** 0070: paid by the patient in the app, not at the desk. */
    onlinePaymentId: uuid('online_payment_id').references(
      (): AnyPgColumn => onlinePayments.id,
      { onDelete: 'set null' },
    ),
    receivedBy: uuid('received_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    receivedAt: timestamp('received_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('invoice_payments_invoice_idx').on(t.invoiceId)],
);

/** Money given back (0058). Never edited or deleted (a trigger refuses). */
export const invoiceRefunds = pgTable(
  'invoice_refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => invoicePayments.id, { onDelete: 'cascade' }),
    number: integer('number').notNull().default(0),
    amount: integer('amount').notNull(),
    method: paymentMethodEnum('method').notNull(),
    reason: text('reason').notNull(),
    reference: text('reference'),
    /** 0073: sent back through the provider that took it in the app. */
    viaGateway: boolean('via_gateway').notNull().default(false),
    /** 0073: the visit was cancelled, so it went back by itself. */
    automatic: boolean('automatic').notNull().default(false),
    refundedBy: uuid('refunded_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    refundedAt: timestamp('refunded_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('invoice_refunds_invoice_idx').on(t.invoiceId),
    index('invoice_refunds_payment_idx').on(t.paymentId),
  ],
);

// ---- patient vault ----

export const patientRecords = pgTable(
  'patient_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    subjectType: appointmentSubjectTypeEnum('subject_type')
      .notNull()
      .default('self'),
    familyMemberId: uuid('family_member_id').references(
      () => familyMembers.id,
      {
        onDelete: 'set null',
      },
    ),
    recordType: recordTypeEnum('record_type').notNull(),
    source: recordSourceEnum('source').notNull().default('patient_upload'),
    filePath: text('file_path').notNull(),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    linkedAppointmentId: uuid('linked_appointment_id').references(
      () => appointments.id,
      {
        onDelete: 'set null',
      },
    ),
    uploadedBy: uuid('uploaded_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('patient_records_patient_idx').on(t.patientId)],
);

/**
 * The "flagged prominently" summary from the product doc's clinic-side
 * patient view — allergies, chronic conditions, blood group, active
 * medications. One row per subject (self or a family member), not per
 * upload: unlike patient_records this is a small structured fact sheet,
 * kept current rather than accumulated. Both the patient and any clinic
 * they've visited can write to it (patient-owns-the-record: doctors write,
 * the patient always keeps read/write on their own copy) — same
 * clinical-sensitivity boundary as patient_records for who at a clinic can
 * reach it (owner/junior_doctor, never receptionist).
 */
export const medicalSummaries = pgTable(
  'medical_summaries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    subjectType: appointmentSubjectTypeEnum('subject_type')
      .notNull()
      .default('self'),
    familyMemberId: uuid('family_member_id').references(
      () => familyMembers.id,
      {
        onDelete: 'cascade',
      },
    ),
    bloodGroup: bloodGroupEnum('blood_group'),
    allergies: text('allergies').array().notNull().default([]),
    chronicConditions: text('chronic_conditions').array().notNull().default([]),
    activeMedications: text('active_medications').array().notNull().default([]),
    updatedBy: uuid('updated_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  // One row per subject: enforced with two partial unique indexes in
  // 0012_medical_summaries.sql (family_member_id is nullable, so a single
  // plain unique(patientId, subjectType, familyMemberId) constraint would
  // let NULL != NULL admit multiple "self" rows) — MedicalSummaryService's
  // upsert also selects-then-branches rather than relying on
  // onConflictDoUpdate against a partial index.
  (t) => [index('medical_summaries_patient_idx').on(t.patientId)],
);

/**
 * "The record is hers, and she decides who reads it" (journeys.html,
 * Patient · Step 07). A patient-created, token-gated, read-only view into
 * a subject's history — scope (which of clinical history/lab reports/
 * other records), a fixed-window or revocable duration, no account needed
 * to view. See record_share_accesses below for the audit half.
 */
export const recordShares = pgTable(
  'record_shares',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    subjectType: appointmentSubjectTypeEnum('subject_type')
      .notNull()
      .default('self'),
    familyMemberId: uuid('family_member_id').references(
      () => familyMembers.id,
      { onDelete: 'cascade' },
    ),
    token: text('token').notNull().unique(),
    includeClinicalHistory: boolean('include_clinical_history')
      .notNull()
      .default(true),
    includeLabReports: boolean('include_lab_reports').notNull().default(true),
    includeOtherRecords: boolean('include_other_records')
      .notNull()
      .default(false),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('record_shares_patient_idx').on(t.patientId),
    index('record_shares_token_idx').on(t.token),
  ],
);

/**
 * A viewer opening a share link is never an authenticated Supabase
 * session — this can only ever record *that* the link was opened and
 * *when*, not *who* by. An honest limit of an unauthenticated link, not a
 * shortcut taken here.
 */
export const recordShareAccesses = pgTable(
  'record_share_accesses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shareId: uuid('share_id')
      .notNull()
      .references(() => recordShares.id, { onDelete: 'cascade' }),
    accessedAt: timestamp('accessed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('record_share_accesses_share_idx').on(t.shareId)],
);

// ---- audit ----

export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorUserId: uuid('actor_user_id').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    actorRole: text('actor_role').notNull(),
    action: auditActionEnum('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: uuid('resource_id'),
    clinicId: uuid('branch_id').references(() => clinics.id, {
      onDelete: 'set null',
    }),
    patientId: uuid('patient_id').references(() => patients.id, {
      onDelete: 'set null',
    }),
    metadata: jsonb('metadata').notNull().default({}),
    /** Where the request came from, as the web app reports it (see requestOrigin). */
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('audit_log_actor_idx').on(t.actorUserId),
    index('audit_log_resource_idx').on(t.resourceType, t.resourceId),
    index('audit_log_branch_time_idx').on(t.clinicId, t.createdAt),
  ],
);

/**
 * A device a staff member passed the second sign-in step on: it skips the
 * step until expiresAt. The device holds the token; only its hash is here.
 */
export const trustedDevices = pgTable(
  'trusted_devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('trusted_devices_user_idx').on(t.userId)],
);

/** A staff member's lock-screen PIN, hashed (see ScreenLockService). */
export const staffPins = pgTable('staff_pins', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => authUsers.id, { onDelete: 'cascade' }),
  pinHash: text('pin_hash').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * A locked sign-in session (auth.sessions id): the API refuses its clinic
 * requests until the PIN is entered (ClinicRoleGuard).
 */
export const sessionLocks = pgTable(
  'session_locks',
  {
    sessionId: uuid('session_id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    lockedAt: timestamp('locked_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    failedAttempts: integer('failed_attempts').notNull().default(0),
  },
  (t) => [index('session_locks_user_idx').on(t.userId)],
);

/**
 * A staff member's authenticator app (TOTP) for the second sign-in step.
 * Only the API reads it; see SecondStepService.
 */
export const staffAuthenticators = pgTable('staff_authenticators', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => authUsers.id, { onDelete: 'cascade' }),
  secret: text('secret').notNull(),
  /** Null until the first code is entered: set up but not yet proven. */
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  /** The 30-second step of the last code accepted; a code works once. */
  lastUsedStep: bigint('last_used_step', { mode: 'number' }),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ---- notifications ----

export const notificationLog = pgTable(
  'notification_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventType: text('event_type').notNull(),
    channel: notificationChannelEnum('channel').notNull(),
    /** Null for a patient the clinic registered who has no sign-in (0062). */
    recipientUserId: uuid('recipient_user_id').references(() => authUsers.id, {
      onDelete: 'cascade',
    }),
    relatedAppointmentId: uuid('related_appointment_id').references(
      () => appointments.id,
      {
        onDelete: 'set null',
      },
    ),
    status: notificationStatusEnum('status').notNull().default('queued'),
    providerMessageId: text('provider_message_id'),
    // Added in 0003_notification_message.sql.
    message: text('message'),
    sendAfter: timestamp('send_after', { withTimezone: true }),
    templateKey: text('template_key'),
    payload: jsonb('payload').$type<Record<string, string>>(),
    locale: text('locale'),
    recipient: jsonb('recipient').$type<{
      userId: string;
      phone?: string;
      email?: string;
    }>(),
    /** One recipient's copy of a clinic's scheduled email (0079). */
    scheduledEmailId: uuid('scheduled_email_id').references(
      () => scheduledEmails.id,
      { onDelete: 'cascade' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Why it failed: 'not_configured', the provider's answer (0080). */
    error: text('error'),
  },
  (t) => [index('notification_log_recipient_idx').on(t.recipientUserId)],
);

/** An email a clinic writes to its patients, now or later (0079). */
export const scheduledEmails = pgTable(
  'scheduled_emails',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinicId: uuid('branch_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    createdBy: uuid('created_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    senderName: text('sender_name').notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    sendAt: timestamp('send_at', { withTimezone: true }).notNull(),
    recipientCount: integer('recipient_count').notNull(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: uuid('cancelled_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    alsoSms: boolean('also_sms').notNull().default(false),
  },
  (t) => [index('scheduled_emails_branch_idx').on(t.clinicId, t.sendAt)],
);

// Added in 0005_push_subscriptions.sql.
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('push_subscriptions_user_idx').on(t.userId)],
);

// Added in 0021_expo_push_tokens.sql.
export const expoPushTokens = pgTable(
  'expo_push_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => authUsers.id, { onDelete: 'cascade' }),
    token: text('token').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('expo_push_tokens_user_idx').on(t.userId)],
);

// ---- wallet requests and insurance claims (0054) ----

export const paymentRequestStatusEnum = pgEnum('payment_request_status', [
  'pending',
  'approved',
  'declined',
  'expired',
  'cancelled',
  'failed',
]);
export const claimStatusEnum = pgEnum('claim_status', [
  'submitted',
  'in_review',
  'query_raised',
  'approved',
  'rejected',
  'paid',
]);

/** A JazzCash / Easypaisa "request to pay" sent to the patient's phone. */
export const paymentRequests = pgTable(
  'payment_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    clinicId: uuid('branch_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    method: paymentMethodEnum('method').notNull(),
    mobile: text('mobile').notNull(),
    amount: integer('amount').notNull(),
    status: paymentRequestStatusEnum('status').notNull().default('pending'),
    gateway: text('gateway').notNull(),
    providerRef: text('provider_ref').notNull().unique(),
    failureReason: text('failure_reason'),
    paymentId: uuid('payment_id').references(() => invoicePayments.id, {
      onDelete: 'set null',
    }),
    createdBy: uuid('created_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    /** The gateway's own ID for the transaction (0071), once it gives one. */
    gatewayTxnId: text('gateway_txn_id'),
    /** The gateway's approval came after this had expired or been cancelled. */
    lateAt: timestamp('late_at', { withTimezone: true }),
    /** Money that came in but couldn't go on the bill, going back (0071). */
    refundStatus: text('refund_status').$type<RefundStatus>(),
    refundRef: text('refund_ref'),
    refundError: text('refund_error'),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
  },
  (t) => [index('payment_requests_invoice_idx').on(t.invoiceId)],
);

/**
 * A patient paying one bill or several in the app (0070), through
 * CareConnect's payment account. Answered like a desk's wallet request.
 */
export const onlinePayments = pgTable(
  'online_payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    method: paymentMethodEnum('method').notNull(),
    /** The wallet's mobile account; none for a card. */
    mobile: text('mobile'),
    amount: integer('amount').notNull(),
    status: paymentRequestStatusEnum('status').notNull().default('pending'),
    gateway: text('gateway').notNull(),
    providerRef: text('provider_ref').notNull().unique(),
    failureReason: text('failure_reason'),
    cardLast4: text('card_last4'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    /** The gateway's own ID for the transaction (0071), once it gives one. */
    gatewayTxnId: text('gateway_txn_id'),
    /** The gateway's approval came after this had expired or been cancelled. */
    lateAt: timestamp('late_at', { withTimezone: true }),
    /** Money that came in but couldn't go on the bill, going back (0071). */
    refundStatus: text('refund_status').$type<RefundStatus>(),
    refundRef: text('refund_ref'),
    refundError: text('refund_error'),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    /** 0073: the visit this pays for as it's booked; its bill opens when the money comes. */
    appointmentId: uuid('appointment_id').references(
      (): AnyPgColumn => appointments.id,
      { onDelete: 'set null' },
    ),
  },
  (t) => [index('online_payments_account_idx').on(t.accountId, t.createdAt)],
);

export const onlinePaymentItems = pgTable(
  'online_payment_items',
  {
    onlinePaymentId: uuid('online_payment_id')
      .notNull()
      .references(() => onlinePayments.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    amount: integer('amount').notNull(),
    paymentId: uuid('payment_id').references(() => invoicePayments.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [
    primaryKey({ columns: [t.onlinePaymentId, t.invoiceId] }),
    index('online_payment_items_invoice_idx').on(t.invoiceId),
  ],
);

/** due → sending → pending (the gateway is on it) or refunded; failed is retried. */
export type RefundStatus =
  'due' | 'sending' | 'pending' | 'refunded' | 'failed';

export const paymentWebhookStatusEnum = pgEnum('payment_webhook_status', [
  'applied',
  'late',
  'ignored',
  'unmatched',
  'mismatch',
]);

/**
 * Each verified webhook a payment gateway sent (0071), once per provider
 * and event id, and what it did.
 */
export const paymentWebhookEvents = pgTable(
  'payment_webhook_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    reference: text('reference'),
    transactionId: text('transaction_id'),
    outcome: text('outcome').notNull().$type<WebhookOutcome>(),
    amount: integer('amount'),
    reason: text('reason'),
    cardLast4: text('card_last4'),
    status: paymentWebhookStatusEnum('status').notNull(),
    note: text('note'),
    payload: jsonb('payload').notNull(),
    paymentRequestId: uuid('payment_request_id').references(
      () => paymentRequests.id,
      { onDelete: 'set null' },
    ),
    onlinePaymentId: uuid('online_payment_id').references(
      () => onlinePayments.id,
      { onDelete: 'set null' },
    ),
    receivedAt: timestamp('received_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: uuid('resolved_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [unique().on(t.provider, t.eventId)],
);
export type WebhookOutcome = 'approved' | 'declined' | 'failed' | 'refunded';

/** What a payer owes for a visit. `number` is issued by a trigger (CL-<number>). */
export const insuranceClaims = pgTable(
  'insurance_claims',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    clinicId: uuid('branch_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .unique()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    number: integer('number').notNull().default(0),
    payer: patientPayerEnum('payer').notNull(),
    amount: integer('amount').notNull(),
    status: claimStatusEnum('status').notNull().default('submitted'),
    approvedAmount: integer('approved_amount'),
    payerReference: text('payer_reference'),
    createdBy: uuid('created_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('insurance_claims_branch_idx').on(t.clinicId, t.status)],
);

export const insuranceClaimEvents = pgTable(
  'insurance_claim_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    claimId: uuid('claim_id')
      .notNull()
      .references(() => insuranceClaims.id, { onDelete: 'cascade' }),
    status: claimStatusEnum('status').notNull(),
    note: text('note'),
    createdBy: uuid('created_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('insurance_claim_events_claim_idx').on(t.claimId, t.createdAt)],
);

/** Ready-made visit notes, shared across the practice (0059). */
export const noteTemplates = pgTable('note_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  organisationId: uuid('organisation_id')
    .notNull()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  notes: text('notes').notNull().default(''),
  diagnosis: text('diagnosis'),
  diagnosisCodes: jsonb('diagnosis_codes')
    .$type<DiagnosisCode[]>()
    .notNull()
    .default([]),
  history: jsonb('history')
    .$type<VisitHistory>()
    .notNull()
    .default({ symptoms: [], onset: null, timing: [] }),
  createdBy: uuid('created_by').references(() => authUsers.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ---- NTN and day close (0055) ----

/** Not on organisations, which anyone can read: an NTN can be a CNIC. */
export const practiceBillingDetails = pgTable('practice_billing_details', {
  organisationId: uuid('organisation_id')
    .primaryKey()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  ntn: text('ntn'),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** The change each branch's drawer starts the day with. */
export const branchCashDrawers = pgTable('branch_cash_drawers', {
  clinicId: uuid('branch_id')
    .primaryKey()
    .references(() => clinics.id, { onDelete: 'cascade' }),
  openingFloat: integer('opening_float').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** A branch's day, closed; with reopenedAt, closed and then reopened. */
export const dayCloses = pgTable(
  'day_closes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    clinicId: uuid('branch_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    businessDate: date('business_date').notNull(),
    openingFloat: integer('opening_float').notNull(),
    cashPayments: integer('cash_payments').notNull(),
    cashRefunds: integer('cash_refunds').notNull().default(0),
    expectedCash: integer('expected_cash')
      .notNull()
      .generatedAlwaysAs(sql`opening_float + cash_payments - cash_refunds`),
    countedCash: integer('counted_cash').notNull(),
    note: text('note'),
    closedBy: uuid('closed_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    closedAt: timestamp('closed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    reopenedBy: uuid('reopened_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    reopenedAt: timestamp('reopened_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('day_closes_one_per_day')
      .on(t.clinicId, t.businessDate)
      .where(sql`reopened_at is null`),
  ],
);

// ---- double-entry ledger (0056) ----

/** The chart of accounts, as ledger_accounts has it. */
export const LEDGER_ACCOUNTS = [
  'cash',
  'jazzcash',
  'easypaisa',
  'card',
  'bank',
  'patients',
  'payers',
  'service_income',
  'discounts',
  'refunds',
  'claim_shortfall',
  'cash_over_short',
  'due_from_careconnect',
  'commission',
  'gateway_fees',
  'gateway',
  'owed_to_partners',
  'commission_income',
] as const;
export type LedgerAccount = (typeof LEDGER_ACCOUNTS)[number];

export const ledgerAccountTypeEnum = pgEnum('ledger_account_type', [
  'asset',
  'liability',
  'income',
  'expense',
]);

export const ledgerAccounts = pgTable('ledger_accounts', {
  code: text('code').$type<LedgerAccount>().primaryKey(),
  type: ledgerAccountTypeEnum('type').notNull(),
  description: text('description').notNull(),
});

export const ledgerTransactionKindEnum = pgEnum('ledger_transaction_kind', [
  'payment',
  'visit',
  'claim',
  'day_close',
  'day_reopen',
  'online_payment',
  'gateway_settlement',
  'payout',
  'refund',
  'payer_change',
]);
export type LedgerTransactionKind =
  (typeof ledgerTransactionKindEnum.enumValues)[number];

/** Never edited or deleted (a trigger refuses). Write with postToLedger. */
export const ledgerTransactions = pgTable(
  'ledger_transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Whose books. */
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    clinicId: uuid('branch_id').references(() => clinics.id, {
      onDelete: 'set null',
    }),
    kind: ledgerTransactionKindEnum('kind').notNull(),
    sourceId: uuid('source_id').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdBy: uuid('created_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique().on(t.organisationId, t.kind, t.sourceId),
    index('ledger_transactions_occurred_idx').on(
      t.organisationId,
      t.occurredAt,
    ),
  ],
);

/** Debits above zero, credits below; a transaction's add up to zero. */
export const ledgerLines = pgTable(
  'ledger_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    transactionId: uuid('transaction_id')
      .notNull()
      .references(() => ledgerTransactions.id, { onDelete: 'cascade' }),
    account: text('account')
      .$type<LedgerAccount>()
      .notNull()
      .references(() => ledgerAccounts.code),
    amount: integer('amount').notNull(),
    payer: patientPayerEnum('payer'),
    partnerId: uuid('partner_id').references(() => organisations.id),
  },
  (t) => [
    index('ledger_lines_transaction_idx').on(t.transactionId),
    index('ledger_lines_partner_idx')
      .on(t.partnerId)
      .where(sql`partner_id is not null`),
  ],
);

/**
 * The video sandbox's setup messages between a visit's two browsers
 * (offer, answer, network candidates). A real provider does this itself.
 */
export const videoSignals = pgTable(
  'video_signals',
  {
    id: bigint('id', { mode: 'number' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    room: text('room').notNull(),
    sender: text('sender').notNull(),
    /** One person in the room (0075); null for everyone. */
    recipient: text('recipient'),
    kind: text('kind').$type<VideoSignalKind>().notNull(),
    payload: jsonb('payload'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('video_signals_room_idx').on(t.room, t.id)],
);

/** How a caregiver's invitation text went. */
export interface CallGuestDelivery {
  status: 'sent' | 'failed';
  error?: string;
  at: string;
}

/** A caregiver invited into a visit's call by SMS (0075). */
export const callGuests = pgTable(
  'call_guests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    appointmentId: uuid('appointment_id')
      .notNull()
      .references(() => appointments.id, { onDelete: 'cascade' }),
    fullName: text('full_name').notNull(),
    phone: text('phone'),
    email: text('email'),
    token: text('token').notNull().unique(),
    invitedBy: uuid('invited_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    invitedByRole: text('invited_by_role')
      .$type<'doctor' | 'patient'>()
      .notNull(),
    delivery: jsonb('delivery').$type<CallGuestDelivery>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    joinedAt: timestamp('joined_at', { withTimezone: true }),
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (t) => [index('call_guests_appointment_idx').on(t.appointmentId)],
);

/** A visit's call: when it connected, and when the doctor ended it (0075). */
export const videoCalls = pgTable('video_calls', {
  appointmentId: uuid('appointment_id')
    .primaryKey()
    .references(() => appointments.id, { onDelete: 'cascade' }),
  connectedAt: timestamp('connected_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  endedBy: uuid('ended_by').references(() => authUsers.id, {
    onDelete: 'set null',
  }),
});

/** A recording of a call's sound, only once everyone in it agreed (0075). */
export const callRecordings = pgTable(
  'call_recordings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    appointmentId: uuid('appointment_id')
      .notNull()
      .references(() => appointments.id, { onDelete: 'cascade' }),
    clinicId: uuid('clinic_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    askedBy: uuid('asked_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    status: text('status')
      .$type<CallRecordingStatus>()
      .notNull()
      .default('asking'),
    askedAt: timestamp('asked_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    stoppedAt: timestamp('stopped_at', { withTimezone: true }),
    filePath: text('file_path'),
    mimeType: text('mime_type'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    durationSeconds: integer('duration_seconds'),
  },
  (t) => [index('call_recordings_appointment_idx').on(t.appointmentId)],
);

/** Each person's answer to a recording request (0075). */
export const callRecordingConsents = pgTable(
  'call_recording_consents',
  {
    recordingId: uuid('recording_id')
      .notNull()
      .references(() => callRecordings.id, { onDelete: 'cascade' }),
    /** The patient's user id, or guest:<call_guests.id>. */
    identity: text('identity').notNull(),
    personName: text('person_name').notNull(),
    role: text('role').$type<'patient' | 'caregiver'>().notNull(),
    allowed: boolean('allowed'),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
    withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.recordingId, t.identity] })],
);

/** A call's live transcript, only once everyone in it agreed (0081). */
export const callTranscripts = pgTable(
  'call_transcripts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    appointmentId: uuid('appointment_id')
      .notNull()
      .references(() => appointments.id, { onDelete: 'cascade' }),
    clinicId: uuid('clinic_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    askedBy: uuid('asked_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    status: text('status')
      .$type<CallTranscriptStatus>()
      .notNull()
      .default('asking'),
    askedAt: timestamp('asked_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    stoppedAt: timestamp('stopped_at', { withTimezone: true }),
    /** A user id, or guest:<call_guests.id>. */
    stoppedBy: text('stopped_by'),
  },
  (t) => [index('call_transcripts_appointment_idx').on(t.appointmentId)],
);

/** Each person's answer to a transcript request (0081). */
export const callTranscriptConsents = pgTable(
  'call_transcript_consents',
  {
    transcriptId: uuid('transcript_id')
      .notNull()
      .references(() => callTranscripts.id, { onDelete: 'cascade' }),
    /** The patient's user id, or guest:<call_guests.id>. */
    identity: text('identity').notNull(),
    personName: text('person_name').notNull(),
    role: text('role').$type<'patient' | 'caregiver'>().notNull(),
    allowed: boolean('allowed'),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.transcriptId, t.identity] })],
);

/** One spoken line, encrypted (0081). */
export const callTranscriptLines = pgTable(
  'call_transcript_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    transcriptId: uuid('transcript_id')
      .notNull()
      .references(() => callTranscripts.id, { onDelete: 'cascade' }),
    clientId: uuid('client_id').notNull(),
    speakerIdentity: text('speaker_identity').notNull(),
    speakerName: text('speaker_name').notNull(),
    speakerRole: text('speaker_role').$type<CallRole>().notNull(),
    lang: text('lang').$type<TranscriptLanguage>().notNull(),
    textSealed: text('text_sealed').notNull(),
    translationSealed: text('translation_sealed'),
    translationLang: text('translation_lang').$type<TranscriptLanguage>(),
    spokenAt: timestamp('spoken_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('call_transcript_lines_transcript_idx').on(
      t.transcriptId,
      t.spokenAt,
    ),
    unique().on(t.transcriptId, t.speakerIdentity, t.clientId),
  ],
);

/** A drafted visit note in SOAP form, for the doctor to change and accept (0082). */
export const soapDrafts = pgTable('soap_drafts', {
  id: uuid('id').primaryKey().defaultRandom(),
  appointmentId: uuid('appointment_id')
    .notNull()
    .unique()
    .references(() => appointments.id, { onDelete: 'cascade' }),
  drafter: text('drafter').notNull(),
  /** The four sections as JSON, encrypted (the draft's id as associated data). */
  sectionsSealed: text('sections_sealed').notNull(),
  lineCount: integer('line_count').notNull(),
  generatedBy: uuid('generated_by').references(() => authUsers.id, {
    onDelete: 'set null',
  }),
  generatedAt: timestamp('generated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  acceptedBy: uuid('accepted_by').references(() => authUsers.id, {
    onDelete: 'set null',
  }),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
});

/** Each attempt at an AI note, counted for the branch: never the text (0083). */
export const soapDraftUsage = pgTable(
  'soap_draft_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    appointmentId: uuid('appointment_id').references(() => appointments.id, {
      onDelete: 'set null',
    }),
    requestedBy: uuid('requested_by').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    drafter: text('drafter').notNull(),
    outcome: text('outcome').$type<SoapDraftOutcome>().notNull(),
    durationMs: integer('duration_ms').notNull(),
    inputChars: integer('input_chars').notNull(),
    outputChars: integer('output_chars').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('soap_draft_usage_branch_idx').on(t.branchId, t.createdAt)],
);

// ---- secure chat (0077) ----

/**
 * A conversation between a patient and a clinic, about the account holder
 * or a family member on their account. Text and files are encrypted by the
 * API (modules/chat/chat-crypto.ts) before they're saved.
 */
export const chatThreads = pgTable(
  'chat_threads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinicId: uuid('branch_id')
      .notNull()
      .references(() => clinics.id, { onDelete: 'cascade' }),
    patientId: uuid('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    familyMemberId: uuid('family_member_id').references(
      () => familyMembers.id,
      { onDelete: 'set null' },
    ),
    practitionerId: uuid('practitioner_id').references(() => practitioners.id, {
      onDelete: 'set null',
    }),
    status: text('status')
      .$type<ChatThreadStatus>()
      .notNull()
      .default('requested'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastMessageId: bigint('last_message_id', { mode: 'number' }),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    patientReadId: bigint('patient_read_id', { mode: 'number' })
      .notNull()
      .default(0),
    clinicReadId: bigint('clinic_read_id', { mode: 'number' })
      .notNull()
      .default(0),
  },
  (t) => [
    index('chat_threads_branch_idx').on(t.clinicId, t.lastMessageAt),
    index('chat_threads_patient_idx').on(t.patientId, t.lastMessageAt),
  ],
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: bigint('id', { mode: 'number' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => chatThreads.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<ChatMessageKind>().notNull().default('message'),
    senderRole: text('sender_role').$type<'patient' | 'staff'>().notNull(),
    senderUserId: uuid('sender_user_id').references(() => authUsers.id, {
      onDelete: 'set null',
    }),
    senderName: text('sender_name').notNull(),
    bodyEnc: text('body_enc'),
    filePath: text('file_path'),
    fileEnc: text('file_enc'),
    fileNameEnc: text('file_name_enc'),
    fileMime: text('file_mime'),
    fileSize: integer('file_size'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('chat_messages_thread_idx').on(t.threadId, t.id)],
);
