import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type {
  CheckInAppointmentInput,
  CreateClinicInput,
  CreatePractitionerLeaveInput,
  InviteStaffInput,
  MoveVisitStageInput,
  RecordVitalsInput,
  VitalTargets,
  AddMedicationInput,
  AddPatientInput,
  PatientListQuery,
  UpdatePatientCareInput,
  UpdatePatientIdentityInput,
  UpsertMedicalSummaryInput,
  UpsertPractitionerClinicInput,
} from '@careconnect/validation';
import { hasClinicalCriteria } from '@careconnect/validation';
import {
  ROLE_PERMISSION_OFF_BY_DEFAULT,
  type AppointmentStatus,
  type RecordType,
  staffPermissions,
} from '@careconnect/shared-types';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  and,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNull,
  lt,
  max,
  ne,
  or,
  type AnyColumn,
  type SQL,
  sql,
} from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import { SUPABASE_ADMIN } from '../../common/supabase/supabase-admin.module';
import { maskNationalId, maskPhone } from '../../common/util/mask';
import {
  appointments,
  authUsers,
  clinicStaff,
  staffAuthenticators,
  trustedDevices,
  clinics,
  familyMembers,
  patientAssignments,
  patientRecords,
  patients,
  practiceVisitTypes,
  practitionerClinic,
  practitionerLeave,
  practitioners,
  vitalAlerts,
  vitals,
  waitlistEntries,
  organisations,
  practicePatientBranches,
  practicePatients,
  staffPatientFavorites,
} from '../../common/database/schema';
import {
  EVENT_PATIENT_CHECKED_IN,
  EVENT_STAFF_INVITED,
  PatientCheckedInEvent,
  StaffInvitedEvent,
} from '../notifications/events';
import { slugify } from '../../common/util/slug';
import { offeredVisitTypes } from '../booking/visit-types';
import {
  clinicDateTime,
  DAY_MS,
  toClinicDateString,
} from '../booking/availability';
import { staffNameAt } from '../../common/database/staff-name';
import { meetingClinicalCriteria, withUpcomingVisit } from './patient-criteria';
import { ClinicalService } from '../clinical/clinical.service';
import { MedicationsService } from '../medications/medications.service';
import { BillingService } from '../billing/billing.service';
import { formatVisitToken } from './visit-token';
import { MedicalSummaryService } from '../medical-summary/medical-summary.service';
import { SecuritySettingsService } from './security-settings.service';
import { doctorDelayMinutes } from './doctor-status.service';
import { careKey, PatientCareService } from './patient-care.service';
import {
  PatientMergeService,
  type PracticeSubject,
  subjectFromKey,
} from './patient-merge.service';
import { isAdultOn, outOfRange, sameReadings } from './vital-alerts';
import { ruleHits, sameHits } from './alert-rules';
import { AlertRulesService } from './alert-rules.service';
import type { Subject } from './patient-care.service';
import { VaultService, type UploadedFile } from '../vault/vault.service';
import { NotificationDispatcher } from '../notifications/notification-dispatcher.service';
import { maskEmail } from '../../common/util/mask';
import { toNotificationLocale } from '../notifications/templates';

/** Enough earlier checks for any rule: 3 in a row, or a month of weights. */
const EARLIER_CHECKS = 60;
const MAX_ALERTS = 200;
/** How long acknowledged alerts stay on the Alerts page. */
const ACKNOWLEDGED_FOR_DAYS = 30;

/** A visit with any quick-triage flag: it goes to the front of its doctor's queue. */
const isUrgent = sql<boolean>`cardinality(${appointments.triageFlags}) > 0`;

/** A patient's email: the one on their record, else the one they sign in with. Needs authUsers joined on patients.id. */
const contactEmail = sql<
  string | null
>`coalesce(${patients.email}, ${authUsers.email})`;

/** The latest visit they came to: not one booked, cancelled or missed. */
const lastAttendedVisit =
  sql<Date | null>`max(${appointments.scheduledStart}) filter (where ${appointments.status} in ('checked_in', 'completed'))`.mapWith(
    appointments.scheduledStart,
  );

@Injectable()
export class ClinicService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SUPABASE_ADMIN) private readonly supabaseAdmin: SupabaseClient,
    private readonly eventEmitter: EventEmitter2,
    private readonly vaultService: VaultService,
    private readonly medicalSummaryService: MedicalSummaryService,
    private readonly securitySettings: SecuritySettingsService,
    private readonly patientCare: PatientCareService,
    private readonly patientMerges: PatientMergeService,
    private readonly notifications: NotificationDispatcher,
    private readonly clinicalService: ClinicalService,
    private readonly medicationsService: MedicationsService,
    private readonly billing: BillingService,
    private readonly alertRules: AlertRulesService,
  ) {}

  /** Hides the middle of patients' phone numbers for this caller when the clinic masks them (see SecuritySettingsService.masksFor). */
  private async phoneFor(
    clinicId: string,
    callerId: string,
  ): Promise<(phone: string | null) => string | null> {
    return (await this.securitySettings.masksFor(clinicId, callerId))
      ? maskPhone
      : (phone) => phone;
  }

  /** Emails follow the clinic's phone masking: hidden for the same callers. */
  private async emailFor(
    clinicId: string,
    callerId: string,
  ): Promise<(email: string | null) => string | null> {
    return (await this.securitySettings.masksFor(clinicId, callerId))
      ? (email) => (email ? maskEmail(email) : null)
      : (email) => email;
  }

  /** Same rule for CNIC / B-Form numbers. */
  private async nationalIdFor(
    clinicId: string,
    callerId: string,
  ): Promise<(nationalId: string | null) => string | null> {
    return (await this.securitySettings.masksFor(clinicId, callerId))
      ? maskNationalId
      : (nationalId) => nationalId;
  }

  /** The account signing in with this email, if there is one (emails are stored lower-case). */
  private async accountByEmail(
    email: string,
  ): Promise<{ id: string } | undefined> {
    const [row] = await this.db
      .select({ id: authUsers.id })
      .from(authUsers)
      .where(eq(sql`lower(${authUsers.email})`, email.toLowerCase()))
      .limit(1);
    return row;
  }

  /**
   * Creates an account for someone the clinic adds (staff, or a patient at
   * the front desk): Supabase emails them a link to set their password
   * (the invite email; it lands on /auth/confirm, then /set-password).
   */
  private async inviteAccount(
    email: string,
    fullName: string,
  ): Promise<string> {
    const { data, error } =
      await this.supabaseAdmin.auth.admin.inviteUserByEmail(email, {
        data: { full_name: fullName },
      });
    if (error || !data.user) {
      throw new BadRequestException(
        `Could not create an account for ${email}: ${error?.message ?? 'unknown error'}`,
      );
    }
    return data.user.id;
  }

  private async isOwner(clinicId: string, userId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: clinicStaff.id })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, userId),
          eq(clinicStaff.role, 'owner'),
        ),
      )
      .limit(1);
    return !!row;
  }

  /** What the caller can do here: their role's ceiling minus what's revoked. */
  private async permissionsOf(clinicId: string, userId: string) {
    const [row] = await this.db
      .select({
        role: clinicStaff.role,
        revokedPermissions: clinicStaff.revokedPermissions,
      })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, userId),
          eq(clinicStaff.status, 'active'),
        ),
      )
      .limit(1);
    return row ? staffPermissions(row.role, row.revokedPermissions) : [];
  }

  private async isActiveJuniorDoctor(
    clinicId: string,
    callerId: string,
  ): Promise<boolean> {
    const [row] = await this.db
      .select({ id: clinicStaff.id })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, callerId),
          eq(clinicStaff.role, 'junior_doctor'),
          eq(clinicStaff.status, 'active'),
        ),
      )
      .limit(1);
    return !!row;
  }

  /**
   * If the caller is an active junior doctor, require a patient_assignments
   * row for this patient/family member — every junior-doctor-reachable
   * action (notes, histories, vitals, attaching records) is scoped to
   * explicitly assigned patients, per the product doc's assignment-scoped
   * design (see 0015_patient_assignments.sql). Owner and receptionist
   * callers never hit this check. Throws `onUnassigned` when scoped and
   * not assigned.
   */
  private async assertJuniorDoctorAssigned(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId: string | undefined | null,
    onUnassigned: () => Error,
  ): Promise<void> {
    if (!(await this.isActiveJuniorDoctor(clinicId, callerId))) {
      return;
    }
    const [assigned] = await this.db
      .select({ id: patientAssignments.id })
      .from(patientAssignments)
      .where(
        and(
          eq(patientAssignments.clinicId, clinicId),
          eq(patientAssignments.juniorDoctorUserId, callerId),
          eq(patientAssignments.patientId, patientId),
          familyMemberId
            ? eq(patientAssignments.familyMemberId, familyMemberId)
            : isNull(patientAssignments.familyMemberId),
        ),
      )
      .limit(1);
    if (!assigned) {
      throw onUnassigned();
    }
  }

  /**
   * The same scoping for a list query: a condition keeping only rows whose
   * patient/family member is assigned to the caller. undefined (no
   * filtering) for anyone but a junior doctor.
   */
  private async assignedOnly(
    clinicId: string,
    callerId: string,
    subject: {
      patientId: AnyColumn | SQL;
      familyMemberId: AnyColumn | SQL;
    },
  ): Promise<SQL | undefined> {
    if (!(await this.isActiveJuniorDoctor(clinicId, callerId))) {
      return undefined;
    }
    return exists(
      this.db
        .select({ id: patientAssignments.id })
        .from(patientAssignments)
        .where(
          and(
            eq(patientAssignments.clinicId, clinicId),
            eq(patientAssignments.juniorDoctorUserId, callerId),
            eq(patientAssignments.patientId, subject.patientId),
            sql`${patientAssignments.familyMemberId} is not distinct from ${subject.familyMemberId}`,
          ),
        ),
    );
  }

  /**
   * Shared by every "has this clinic actually treated this patient/family
   * member, and — if the caller is a junior doctor — are they specifically
   * assigned to this patient" gate.
   */
  /** Whether this branch registered the person (Add patient), visit or not. */
  private async registeredHere(
    clinicId: string,
    patientId: string,
    familyMemberId?: string | null,
  ): Promise<boolean> {
    const [row] = await this.db
      .select({ id: practicePatients.id })
      .from(practicePatients)
      .innerJoin(
        practicePatientBranches,
        eq(practicePatientBranches.practicePatientId, practicePatients.id),
      )
      .where(
        and(
          eq(practicePatientBranches.clinicId, clinicId),
          eq(practicePatients.patientId, patientId),
          familyMemberId
            ? eq(practicePatients.familyMemberId, familyMemberId)
            : isNull(practicePatients.familyMemberId),
        ),
      )
      .limit(1);
    return !!row;
  }

  /** Appointments for one person: the account holder's own, or one family member's. */
  private isSubject(s: { patientId: string; familyMemberId: string | null }) {
    return and(
      eq(appointments.patientId, s.patientId),
      s.familyMemberId
        ? eq(appointments.familyMemberId, s.familyMemberId)
        : eq(appointments.subjectType, 'self'),
    )!;
  }

  /** This person, and any records merged into theirs at this practice. */
  private async withMergedRecords(
    clinicId: string,
    subject: { patientId: string; familyMemberId: string | null },
  ) {
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    const { mergedHere } = await this.patientMerges.resolver(organisationId);
    return [
      subject,
      ...(mergedHere.get(careKey(subject)) ?? []).map((m) => m.merged),
    ];
  }

  /** A record a staff member may open: the practice, and everyone it covers (merges followed). */
  async recordOf(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId?: string,
  ) {
    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
    );
    return {
      organisationId: await this.patientMerges.organisationOf(clinicId),
      subjects: await this.withMergedRecords(clinicId, {
        patientId,
        familyMemberId: familyMemberId ?? null,
      }),
    };
  }

  /** Seen at this branch (themself, or as a record since merged into theirs), or added here. */
  private async isPatientHere(
    clinicId: string,
    subject: { patientId: string; familyMemberId: string | null },
  ): Promise<boolean> {
    const subjects = await this.withMergedRecords(clinicId, subject);
    const [hasVisited] = await this.db
      .select({ id: appointments.id })
      .from(appointments)
      .where(
        and(
          eq(appointments.clinicId, clinicId),
          or(...subjects.map((s) => this.isSubject(s))),
        ),
      )
      .limit(1);
    return (
      !!hasVisited ||
      this.registeredHere(clinicId, subject.patientId, subject.familyMemberId)
    );
  }

  /** One person's visits at this branch, newest first, with those of records merged into theirs. */
  private async visitsOf(clinicId: string, subject: Subject) {
    const subjects = await this.withMergedRecords(clinicId, subject);
    const visits = await this.db
      .select({
        appointmentId: appointments.id,
        scheduledStart: appointments.scheduledStart,
        status: appointments.status,
        visitType: appointments.visitType,
        reason: appointments.reason,
        practitionerName: practitioners.fullName,
        patientId: appointments.patientId,
        familyMemberId: appointments.familyMemberId,
      })
      .from(appointments)
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .where(
        and(
          eq(appointments.clinicId, clinicId),
          or(...subjects.map((s) => this.isSubject(s))),
        ),
      )
      .orderBy(desc(appointments.scheduledStart));
    return this.labelMergedVisits(
      clinicId,
      subject.patientId,
      subject.familyMemberId,
      visits,
    );
  }

  /** Marks visits that came from a record merged into this one with that record's MRN. */
  private async labelMergedVisits<
    T extends { patientId: string; familyMemberId: string | null },
  >(
    clinicId: string,
    patientId: string,
    familyMemberId: string | null,
    visits: T[],
  ) {
    const own = careKey({ patientId, familyMemberId });
    const others = visits.filter((v) => careKey(v) !== own);
    const people = others.length
      ? await this.patientMerges.practiceSubjects(
          await this.patientMerges.organisationOf(clinicId),
        )
      : [];
    return visits.map(({ patientId: _p, familyMemberId: _f, ...visit }) => ({
      ...visit,
      fromMrn:
        careKey({ patientId: _p, familyMemberId: _f }) === own
          ? null
          : (people.find(
              (p) =>
                careKey(p) === careKey({ patientId: _p, familyMemberId: _f }),
            )?.mrn ?? null),
    }));
  }

  /**
   * A record's merge state at this practice, and its possible duplicates:
   * what it was merged into (if anything), what was merged into it, and
   * other records that look like the same person. Identifiers masked as
   * for the rest of the record.
   */
  private async mergeView(
    clinicId: string,
    callerId: string,
    subject: { patientId: string; familyMemberId: string | null },
  ) {
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    const [
      { mergedInto, mergedHere },
      people,
      duplicates,
      nationalId,
      phone,
      email,
    ] = await Promise.all([
      this.patientMerges.resolver(organisationId),
      this.patientMerges.practiceSubjects(organisationId),
      this.patientMerges.duplicates(clinicId),
      this.nationalIdFor(clinicId, callerId),
      this.phoneFor(clinicId, callerId),
      this.emailFor(clinicId, callerId),
    ]);
    const key = careKey(subject);
    const describe = (s: {
      patientId: string;
      familyMemberId: string | null;
    }) => {
      const person = people.find((p) => careKey(p) === careKey(s));
      return {
        patientId: s.patientId,
        familyMemberId: s.familyMemberId,
        fullName: person?.fullName ?? null,
        mrn: person?.mrn ?? null,
        nationalId: nationalId(person?.nationalId ?? null),
        dob: person?.dob ?? null,
        phone: phone(person?.phone ?? null),
        email: email(person?.email ?? null),
      };
    };
    const into = mergedInto.get(key);
    return {
      mergedInto: into ? { mergeId: into.id, ...describe(into.kept) } : null,
      mergedHere: (mergedHere.get(key) ?? []).map((m) => ({
        mergeId: m.id,
        mergedAt: m.mergedAt,
        ...describe(m.merged),
      })),
      possibleDuplicates: duplicates
        .filter((d) => careKey(d.a) === key || careKey(d.b) === key)
        .map((d) => ({
          ...describe(careKey(d.a) === key ? d.b : d.a),
          reasons: d.reasons,
        })),
    };
  }

  async assertClinicHasTreated(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId?: string,
  ): Promise<void> {
    const notFound = () =>
      new NotFoundException(
        familyMemberId
          ? 'Family member not found at this clinic'
          : 'Patient not found at this clinic',
      );

    const subject = { patientId, familyMemberId: familyMemberId ?? null };
    if (!(await this.isPatientHere(clinicId, subject))) {
      throw notFound();
    }

    await this.assertJuniorDoctorAssigned(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
      notFound,
    );
  }

  /**
   * A new practice: a clinic organisation owned by this practitioner, with
   * this clinic as its first branch.
   *
   * Also seats the owner as staff — every /clinic/:clinicSlug/* page and
   * endpoint gates on a branch_staff row (see resolveClinicStaffBySlug),
   * not on organisations.ownerPractitionerId, so without this an owner
   * could create a clinic and then immediately fail to reach its own
   * dashboard.
   */
  async createClinic(ownerPractitionerId: string, input: CreateClinicInput) {
    return this.db.transaction(async (tx) => {
      const slug = slugify(input.name);
      const [organisation] = await tx
        .insert(organisations)
        .values({ type: 'clinic', name: input.name, slug, ownerPractitionerId })
        .returning({ id: organisations.id });
      if (!organisation) {
        throw new Error('Organisation insert returned no row');
      }
      const [row] = await tx
        .insert(clinics)
        .values({ organisationId: organisation.id, slug, ...input })
        .returning();
      if (!row) {
        throw new Error('Clinic insert returned no row');
      }
      await tx.insert(clinicStaff).values({
        clinicId: row.id,
        userId: ownerPractitionerId,
        role: 'owner',
        status: 'active',
      });
      return row;
    });
  }

  /** Every branch of the practices this practitioner owns. */
  async listMyClinics(ownerPractitionerId: string) {
    const rows = await this.db
      .select({ clinic: clinics })
      .from(clinics)
      .innerJoin(organisations, eq(organisations.id, clinics.organisationId))
      .where(eq(organisations.ownerPractitionerId, ownerPractitionerId));
    return rows.map((r) => r.clinic);
  }

  /**
   * null (not 404) when unset: a freshly registered doctor has no row yet,
   * and the Working hours page treats that as "start from defaults".
   */
  async getPractitionerConfig(practitionerId: string, clinicId: string) {
    const [row] = await this.db
      .select()
      .from(practitionerClinic)
      .where(
        and(
          eq(practitionerClinic.practitionerId, practitionerId),
          eq(practitionerClinic.clinicId, clinicId),
        ),
      )
      .limit(1);
    if (!row) {
      return null;
    }
    // numeric columns come back from postgres as strings.
    return {
      ...row,
      consultationFee: Number(row.consultationFee),
      visitTypes: await offeredVisitTypes(this.db, row),
    };
  }

  async upsertPractitionerConfig(
    practitionerId: string,
    clinicId: string,
    input: UpsertPractitionerClinicInput,
  ) {
    // clinicId comes from the route param (already guard-verified), not
    // input.clinicId — the schema's clinicId field is redundant here.
    const { clinicId: _ignored, consultationFee, visitTypes, ...rest } = input;
    // Callers that only send a fee offer in-clinic visits at it.
    const offered = visitTypes ?? [
      { visitType: 'in_clinic' as const, fee: consultationFee ?? 0 },
    ];
    // consultation_fee keeps the lowest fee: the directory's "from" fee.
    const values = {
      ...rest,
      consultationFee: String(Math.min(...offered.map((o) => o.fee))),
    };

    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(practitionerClinic)
        .values({ practitionerId, clinicId, ...values })
        .onConflictDoUpdate({
          target: [
            practitionerClinic.practitionerId,
            practitionerClinic.clinicId,
          ],
          set: values,
        })
        .returning();
      if (!row) throw new Error('Upsert did not return the practice');
      // A caller that doesn't say whether a type is paid at booking keeps
      // what was set.
      const before = await tx
        .delete(practiceVisitTypes)
        .where(eq(practiceVisitTypes.practitionerClinicId, row.id))
        .returning({
          visitType: practiceVisitTypes.visitType,
          prepay: practiceVisitTypes.prepay,
        });
      const saved = offered.map((o) => ({
        visitType: o.visitType,
        fee: o.fee,
        prepay:
          ('prepay' in o ? o.prepay : undefined) ??
          before.find((b) => b.visitType === o.visitType)?.prepay ??
          false,
      }));
      await tx.insert(practiceVisitTypes).values(
        saved.map((o) => ({
          practitionerClinicId: row.id,
          visitType: o.visitType,
          fee: String(o.fee),
          prepay: o.prepay,
        })),
      );
      return {
        ...row,
        consultationFee: Number(row.consultationFee),
        visitTypes: saved,
      };
    });
  }

  async addLeave(practitionerId: string, input: CreatePractitionerLeaveInput) {
    const [row] = await this.db
      .insert(practitionerLeave)
      .values({ practitionerId, ...input })
      .returning();
    return row;
  }

  /**
   * Staff don't need an account before being invited — if no Supabase user
   * exists yet for the given phone, one is created here (service-role Auth
   * Admin API) so the invite always succeeds. The invitee then just logs in
   * normally at the regular login page with that number; post-login routes
   * them to the clinic dashboard since their clinicStaff row already
   * exists. This replaces the earlier "ask them to sign in first" 404 —
   * there was no self-service "register as receptionist/junior doctor" flow
   * for them to go complete, so that error was a dead end.
   */
  async inviteStaff(
    clinicId: string,
    invitedBy: string,
    input: InviteStaffInput,
  ) {
    const existing = await this.accountByEmail(input.email);
    let user = existing;

    // The upsert below would otherwise turn the owner's own row into the
    // invited role, locking them out of their clinic.
    if (user && (await this.isOwner(clinicId, user.id))) {
      throw new ConflictException(
        `${input.email} is this clinic's owner and cannot be invited as staff`,
      );
    }

    // A doctor or junior doctor writes notes and prescriptions under this
    // clinic (see ClinicalService), which requires a real practitioner
    // profile — catch
    // the mismatch here with a clear message instead of a raw FK error
    // later when they try to write their first note. Checked before any
    // account creation below: a brand-new account can never have a
    // practitioner profile, so creating one would only leave an orphan.
    if (input.role === 'junior_doctor' || input.role === 'doctor') {
      const [practitioner] = user
        ? await this.db
            .select({ id: practitioners.id })
            .from(practitioners)
            .where(eq(practitioners.id, user.id))
            .limit(1)
        : [];
      if (!practitioner) {
        throw new BadRequestException(
          `No practitioner profile found for ${input.email} — a doctor must register as a practitioner first, with this same email`,
        );
      }
    }

    const revokedPermissions =
      input.deniedPermissions ??
      ROLE_PERMISSION_OFF_BY_DEFAULT[input.role] ??
      [];

    if (!user) {
      user = { id: await this.inviteAccount(input.email, input.fullName) };
    }

    // Their access before this, if they're already on the team (the audit
    // trail shows a re-invite as a change from this).
    const [previous] = await this.db
      .select({
        role: clinicStaff.role,
        status: clinicStaff.status,
        revokedPermissions: clinicStaff.revokedPermissions,
      })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, user.id),
        ),
      )
      .limit(1);

    const [row] = await this.db
      .insert(clinicStaff)
      .values({
        clinicId,
        userId: user.id,
        role: input.role,
        status: 'active',
        invitedBy,
        fullName: input.fullName,
        revokedPermissions,
      })
      .onConflictDoUpdate({
        target: [clinicStaff.clinicId, clinicStaff.userId],
        set: {
          role: input.role,
          status: 'active',
          fullName: input.fullName,
          revokedPermissions,
        },
      })
      .returning();

    // Awaited: Vercel can freeze the function once the response is sent.
    await this.eventEmitter.emitAsync(
      EVENT_STAFF_INVITED,
      new StaffInvitedEvent(clinicId, user.id, input.role, invitedBy),
    );
    return { row, previous: previous ?? null };
  }

  /**
   * fullName is resolved here (not just the raw clinic_staff row) so the
   * owner's staff page — and the assignment picker below, which otherwise
   * has nothing but indistinguishable user ids to choose between — can
   * show who's who. Owner/junior_doctor always have a practitioners row
   * (see inviteStaff's check above), which is their real registered name —
   * preferred over the invite-time fullName if both exist. Receptionist/
   * assistant have no practitioners row, so clinicStaff.fullName (set at
   * invite time) is all there is; the phone/email fallback below only
   * fires for the handful of pre-migration rows invited before that column
   * existed.
   */
  listStaff(clinicId: string) {
    return this.db
      .select({
        id: clinicStaff.id,
        clinicId: clinicStaff.clinicId,
        userId: clinicStaff.userId,
        role: clinicStaff.role,
        status: clinicStaff.status,
        revokedPermissions: clinicStaff.revokedPermissions,
        fullName: sql<
          string | null
        >`coalesce(${practitioners.fullName}, ${clinicStaff.fullName})`,
        phone: authUsers.phone,
        email: authUsers.email,
      })
      .from(clinicStaff)
      .leftJoin(practitioners, eq(practitioners.id, clinicStaff.userId))
      .innerJoin(authUsers, eq(authUsers.id, clinicStaff.userId))
      .where(eq(clinicStaff.clinicId, clinicId));
  }

  async revokeStaff(clinicId: string, staffId: string) {
    const [row] = await this.db
      .update(clinicStaff)
      .set({ status: 'revoked' })
      .where(
        and(
          eq(clinicStaff.id, staffId),
          eq(clinicStaff.clinicId, clinicId),
          // Same lock-out as inviting the owner: they can't remove themself.
          ne(clinicStaff.role, 'owner'),
        ),
      )
      .returning({
        id: clinicStaff.id,
        userId: clinicStaff.userId,
        role: clinicStaff.role,
        fullName: clinicStaff.fullName,
      });
    if (!row) {
      throw new NotFoundException('Staff member not found at this clinic');
    }
    return row;
  }

  /**
   * The owner's way back in for a staff member who lost their authenticator
   * (a new phone, a reinstalled app): removes their authenticator and
   * forgets every device they verified, so their next sign-in sets up the
   * second step again. Not for the owner's own account.
   */
  async resetSecondStep(clinicId: string, staffId: string) {
    // Named as on the Staff page, so the audit trail says who it was.
    const [member] = await this.db
      .select({
        id: clinicStaff.id,
        userId: clinicStaff.userId,
        role: clinicStaff.role,
        fullName: sql<
          string | null
        >`coalesce(${practitioners.fullName}, ${clinicStaff.fullName}, ${authUsers.email})`,
      })
      .from(clinicStaff)
      .leftJoin(practitioners, eq(practitioners.id, clinicStaff.userId))
      .leftJoin(authUsers, eq(authUsers.id, clinicStaff.userId))
      .where(
        and(
          eq(clinicStaff.id, staffId),
          eq(clinicStaff.clinicId, clinicId),
          ne(clinicStaff.role, 'owner'),
        ),
      )
      .limit(1);
    if (!member) {
      throw new NotFoundException('Staff member not found at this clinic');
    }
    await this.db
      .delete(staffAuthenticators)
      .where(eq(staffAuthenticators.userId, member.userId));
    await this.db
      .delete(trustedDevices)
      .where(eq(trustedDevices.userId, member.userId));
    return member;
  }

  /**
   * Non-clinical patient list: name, phone, last visit only. No diagnosis,
   * notes, or prescriptions — a receptionist reads this same endpoint, and
   * clinical_notes is a physically separate table this query never touches.
   *
   * Each family member a patient has booked for at this clinic gets its
   * own row (grouped by familyMemberId, which is NULL — one group — for
   * the patient's own visits) rather than being folded into the patient's
   * own row, so a family member shows up as a distinct patient to staff.
   */
  /**
   * Who is on the caller's patient list, without their details: the same
   * people as `listPatients` with no filters (a junior doctor's assigned
   * ones; a merged record once, as the record it was kept as). For counts.
   */
  async listSubjects(clinicId: string, callerId: string): Promise<Subject[]> {
    const [seen, registered, juniorDoctor, organisationId] = await Promise.all([
      this.db
        .selectDistinct({
          patientId: appointments.patientId,
          familyMemberId: appointments.familyMemberId,
        })
        .from(appointments)
        .where(eq(appointments.clinicId, clinicId)),
      this.db
        .selectDistinct({
          patientId: practicePatients.patientId,
          familyMemberId: practicePatients.familyMemberId,
        })
        .from(practicePatients)
        .innerJoin(
          practicePatientBranches,
          eq(practicePatientBranches.practicePatientId, practicePatients.id),
        )
        .where(eq(practicePatientBranches.clinicId, clinicId)),
      this.isActiveJuniorDoctor(clinicId, callerId),
      this.patientMerges.organisationOf(clinicId),
    ]);
    let assignedKeys: Set<string> | null = null;
    if (juniorDoctor) {
      const assignments = await this.db
        .select({
          patientId: patientAssignments.patientId,
          familyMemberId: patientAssignments.familyMemberId,
        })
        .from(patientAssignments)
        .where(
          and(
            eq(patientAssignments.clinicId, clinicId),
            eq(patientAssignments.juniorDoctorUserId, callerId),
          ),
        );
      assignedKeys = new Set(assignments.map(careKey));
    }
    const { shownAs } = await this.patientMerges.resolver(organisationId);
    const shown = new Map<string, Subject>();
    for (const row of [...seen, ...registered]) {
      if (assignedKeys && !assignedKeys.has(careKey(row))) continue;
      const key = shownAs(careKey(row));
      if (shown.has(key)) continue;
      const [patientId, familyMemberId] = key.split(':');
      shown.set(key, {
        patientId: patientId!,
        familyMemberId: familyMemberId || null,
      });
    }
    return [...shown.values()];
  }

  async listPatients(
    clinicId: string,
    callerId: string,
    filters: PatientListQuery = {},
  ) {
    if (
      hasClinicalCriteria(filters) &&
      !(await this.permissionsOf(clinicId, callerId)).includes('viewRecords')
    ) {
      throw new ForbiddenException(
        'Searching by condition, medicine or allergy needs "View patient records"',
      );
    }
    const query = filters.q;
    const columns = {
      patientId: patients.id,
      guardianFullName: patients.fullName,
      phone: patients.phone,
      patientMrn: patients.mrn,
      patientNationalId: patients.nationalId,
      patientDob: patients.dob,
      patientGender: patients.gender,
      patientPayer: patients.payer,
      city: patients.city,
      familyMemberFullName: familyMembers.fullName,
      familyMemberMrn: familyMembers.mrn,
      familyMemberNationalId: familyMembers.nationalId,
      familyMemberDob: familyMembers.dob,
      familyMemberGender: familyMembers.gender,
      familyMemberPayer: familyMembers.payer,
      email: contactEmail,
    };
    const seen = await this.db
      .select({
        ...columns,
        familyMemberId: appointments.familyMemberId,
        lastVisit: lastAttendedVisit,
      })
      .from(appointments)
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(authUsers, eq(authUsers.id, patients.id))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(eq(appointments.clinicId, clinicId))
      .groupBy(
        patients.id,
        patients.fullName,
        patients.phone,
        appointments.familyMemberId,
        familyMembers.id,
        patients.email,
        authUsers.email,
      )
      .orderBy(desc(max(appointments.scheduledStart)));
    // Patients this branch registered (Add patient), not seen yet.
    const registered = await this.db
      .select({
        ...columns,
        familyMemberId: practicePatients.familyMemberId,
        lastVisit: sql<Date | null>`null`,
      })
      .from(practicePatients)
      .innerJoin(patients, eq(patients.id, practicePatients.patientId))
      .leftJoin(authUsers, eq(authUsers.id, patients.id))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, practicePatients.familyMemberId),
      )
      .innerJoin(
        practicePatientBranches,
        eq(practicePatientBranches.practicePatientId, practicePatients.id),
      )
      .where(eq(practicePatientBranches.clinicId, clinicId));
    const seenKeys = new Set(seen.map((r) => careKey(r)));
    const rows = [
      ...seen,
      ...registered.filter((r) => !seenKeys.has(careKey(r))),
    ];

    // A junior doctor only sees their assigned subset — filtered in JS
    // rather than a SQL join, since a per-row assignment match on a
    // nullable family_member_id is awkward to express as a join condition
    // without risking silently duplicating rows. Both sets are small
    // (one clinic's worth), so this costs nothing that matters.
    let assignedKeys: Set<string> | null = null;
    if (await this.isActiveJuniorDoctor(clinicId, callerId)) {
      const assignments = await this.db
        .select({
          patientId: patientAssignments.patientId,
          familyMemberId: patientAssignments.familyMemberId,
        })
        .from(patientAssignments)
        .where(
          and(
            eq(patientAssignments.clinicId, clinicId),
            eq(patientAssignments.juniorDoctorUserId, callerId),
          ),
        );
      assignedKeys = new Set(
        assignments.map((a) => `${a.patientId}:${a.familyMemberId ?? ''}`),
      );
    }

    const [phone, nationalId, email] = await Promise.all([
      this.phoneFor(clinicId, callerId),
      this.nationalIdFor(clinicId, callerId),
      this.emailFor(clinicId, callerId),
    ]);
    const visible = rows
      .filter(
        (row) =>
          !assignedKeys ||
          assignedKeys.has(`${row.patientId}:${row.familyMemberId ?? ''}`),
      )
      .map((row) => {
        const own = row.familyMemberId
          ? {
              fullName: row.familyMemberFullName ?? row.guardianFullName,
              // Always set for a family member; the join just can't say so.
              mrn: row.familyMemberMrn ?? row.patientMrn,
              nationalId: row.familyMemberNationalId,
              dob: row.familyMemberDob,
              gender: row.familyMemberGender,
              payer: row.familyMemberPayer,
            }
          : {
              fullName: row.guardianFullName,
              mrn: row.patientMrn,
              nationalId: row.patientNationalId,
              dob: row.patientDob,
              gender: row.patientGender,
              payer: row.patientPayer,
            };
        return { ...row, ...own };
      });

    // A record merged into another shows as that one: one row, the latest
    // visit of either, found by either's name, MRN, CNIC or phone.
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    const { shownAs } = await this.patientMerges.resolver(organisationId);
    const groups = new Map<string, typeof visible>();
    for (const row of visible) {
      const key = shownAs(careKey(row));
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const missingKept = [...groups.entries()].filter(
      ([key, members]) => !members.some((m) => careKey(m) === key),
    );
    const practicePeople = missingKept.length
      ? await this.patientMerges.practiceSubjects(organisationId)
      : [];
    const shown = [...groups.entries()]
      // Searched before masking, so a full CNIC or number still finds them.
      .filter(([, members]) =>
        members.some((m) => matchesPatientSearch(m, query)),
      )
      .map(([key, members]) => {
        const lastVisit =
          members
            .map((m) => m.lastVisit)
            .filter((d): d is Date => d !== null)
            .sort((x, y) => y.getTime() - x.getTime())[0] ?? null;
        const own = members.find((m) => careKey(m) === key);
        const memberKeys = members.map(careKey);
        if (own) return { ...own, lastVisit, memberKeys };
        // Kept record never seen at this branch: its details, this branch's visits.
        const person = practicePeople.find((p) => careKey(p) === key)!;
        const guardian = practicePeople.find(
          (p) => p.patientId === person.patientId && !p.familyMemberId,
        );
        return {
          ...members[0]!,
          ...person,
          guardianFullName: guardian?.fullName ?? members[0]!.guardianFullName,
          gender: null,
          payer: null,
          lastVisit,
          memberKeys,
        };
      });

    const patientIds = [
      ...new Set(
        shown.flatMap((r) => r.memberKeys.map((k) => k.split(':')[0]!)),
      ),
    ];
    const [care, vitalsAt, favorites, upcoming, clinical] = await Promise.all([
      this.patientCare.careFor(clinicId, shown),
      this.latestVitalsAt(clinicId, shown),
      this.favoritesOf(organisationId, callerId),
      withUpcomingVisit(this.db, clinicId, filters, patientIds),
      meetingClinicalCriteria(
        this.db,
        clinicId,
        organisationId,
        filters,
        patientIds,
      ),
    ]);
    const anyOf = (set: Set<string>, row: { memberKeys: string[] }) =>
      row.memberKeys.some((k) => set.has(k));
    const daysSince = (date: Date | null) =>
      date ? (Date.now() - date.getTime()) / 86_400_000 : Infinity;
    const today = new Date();
    const age = (dob: string | null) => {
      if (!dob) return null;
      const born = new Date(`${dob}T00:00:00+05:00`);
      let years = today.getFullYear() - born.getFullYear();
      const birthday = new Date(born);
      birthday.setFullYear(today.getFullYear());
      if (birthday > today) years--;
      return years;
    };
    return shown
      .map((row) => ({ row, c: care.get(careKey(row))! }))
      .filter(({ row, c }) => {
        const years = age(row.dob);
        return (
          (!filters.acuity || c.acuity === filters.acuity) &&
          (!filters.doctorId || c.primaryDoctorId === filters.doctorId) &&
          (!filters.payer ||
            (row.payer !== null && filters.payer.includes(row.payer))) &&
          (!filters.city ||
            filters.city.some(
              (city) =>
                (row.city ?? '').trim().toLowerCase() ===
                city.trim().toLowerCase(),
            )) &&
          (!filters.gender || row.gender === filters.gender) &&
          (filters.visitedWithin === undefined ||
            daysSince(row.lastVisit) <= filters.visitedWithin) &&
          (filters.notVisitedFor === undefined ||
            daysSince(row.lastVisit) >= filters.notVisitedFor) &&
          (!upcoming ||
            anyOf(upcoming, row) === (filters.upcoming === 'yes')) &&
          (!clinical || anyOf(clinical, row)) &&
          (!filters.excludeDischarged || c.status !== 'discharged') &&
          (filters.ageMin === undefined ||
            (years !== null && years >= filters.ageMin)) &&
          (filters.ageMax === undefined ||
            (years !== null && years <= filters.ageMax)) &&
          (!filters.favorites || favorites.has(careKey(row))) &&
          (!filters.tab ||
            filters.tab === 'all' ||
            (filters.tab === 'highPriority'
              ? c.acuity === 'high'
              : c.status === filters.tab))
        );
      })
      .map(({ row, c }) => {
        return {
          patientId: row.patientId,
          familyMemberId: row.familyMemberId,
          fullName: row.fullName,
          guardianFullName: row.familyMemberId ? row.guardianFullName : null,
          mrn: row.mrn,
          nationalId: nationalId(row.nationalId),
          dob: row.dob,
          gender: row.gender,
          phone: phone(row.phone),
          email: email(row.email),
          lastVisit: row.lastVisit,
          payer: row.payer,
          city: row.city,
          vitalsRecordedAt: vitalsAt.get(careKey(row)) ?? null,
          favorite: favorites.has(careKey(row)),
          acuity: c.acuity,
          status: c.status,
          primaryDoctorId: c.primaryDoctorId,
          primaryDoctorName: c.primaryDoctorName,
        };
      });
  }

  /**
   * When each person's vitals were last recorded at this branch (at any of
   * their visits, or a merged record's): for the data check's "vitals older
   * than 90 days". Only the date: no readings.
   */
  private async latestVitalsAt(
    clinicId: string,
    people: Array<{ patientId: string; familyMemberId: string | null }>,
  ): Promise<Map<string, Date>> {
    const result = new Map<string, Date>();
    if (people.length === 0) return result;
    const rows = await this.db
      .select({
        patientId: appointments.patientId,
        familyMemberId: appointments.familyMemberId,
        at: max(vitals.createdAt),
      })
      .from(vitals)
      .innerJoin(appointments, eq(appointments.id, vitals.appointmentId))
      .where(
        and(
          eq(appointments.clinicId, clinicId),
          inArray(appointments.patientId, [
            ...new Set(people.map((p) => p.patientId)),
          ]),
        ),
      )
      .groupBy(appointments.patientId, appointments.familyMemberId);
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    const { shownAs } = await this.patientMerges.resolver(organisationId);
    for (const row of rows) {
      if (!row.at) continue;
      const key = shownAs(careKey(row));
      const current = result.get(key);
      if (!current || row.at > current) result.set(key, row.at);
    }
    return result;
  }

  /** The caller's starred patients at this practice, by `patientId:familyMemberId`. */
  private async favoritesOf(
    organisationId: string,
    userId: string,
  ): Promise<Set<string>> {
    const rows = await this.db
      .select({
        patientId: staffPatientFavorites.patientId,
        familyMemberId: staffPatientFavorites.familyMemberId,
      })
      .from(staffPatientFavorites)
      .where(
        and(
          eq(staffPatientFavorites.organisationId, organisationId),
          eq(staffPatientFavorites.userId, userId),
        ),
      );
    return new Set(rows.map((r) => careKey(r)));
  }

  private async isFavorite(
    clinicId: string,
    callerId: string,
    subject: Subject,
  ): Promise<boolean> {
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    return (await this.favoritesOf(organisationId, callerId)).has(
      careKey(subject),
    );
  }

  /** Stars or unstars a patient for the caller. */
  async setFavorite(
    clinicId: string,
    callerId: string,
    subject: Subject,
    favorite: boolean,
  ): Promise<void> {
    await this.assertCanSee(clinicId, callerId, subject);
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    if (favorite) {
      await this.db
        .insert(staffPatientFavorites)
        .values({ userId: callerId, organisationId, ...subject })
        .onConflictDoNothing();
    } else {
      await this.db
        .delete(staffPatientFavorites)
        .where(
          and(
            eq(staffPatientFavorites.userId, callerId),
            eq(staffPatientFavorites.organisationId, organisationId),
            eq(staffPatientFavorites.patientId, subject.patientId),
            subject.familyMemberId
              ? eq(staffPatientFavorites.familyMemberId, subject.familyMemberId)
              : isNull(staffPatientFavorites.familyMemberId),
          ),
        );
    }
  }

  /** The practice's acuity, primary doctor and discharge for a patient or family member. */
  async updatePatientCare(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId: string | undefined,
    input: UpdatePatientCareInput,
  ) {
    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
    );
    const subject = { patientId, familyMemberId: familyMemberId ?? null };
    const before = await this.patientCare.careOf(clinicId, subject);
    await this.patientCare.save(clinicId, subject, callerId, input);
    const after = await this.patientCare.careOf(clinicId, subject);
    return { before, after };
  }

  /** The practice's medicines for this person (and records merged into theirs), with adherence. */
  async listMedications(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId?: string,
  ) {
    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
    );
    const subjects = await this.withMergedRecords(clinicId, {
      patientId,
      familyMemberId: familyMemberId ?? null,
    });
    return this.medicationsService.listFor(
      await this.patientMerges.organisationOf(clinicId),
      subjects,
    );
  }

  async addMedication(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId: string | undefined,
    input: AddMedicationInput,
  ) {
    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
    );
    return this.medicationsService.add(
      await this.patientMerges.organisationOf(clinicId),
      clinicId,
      { patientId, familyMemberId: familyMemberId ?? null },
      callerId,
      input,
      // As with a prescription: a nurse's or junior doctor's waits.
      !(await this.clinicalService.signsWithoutCosign(callerId, clinicId)),
    );
  }

  async confirmMedication(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId: string | undefined,
    medicationId: string,
  ) {
    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
    );
    const subjects = await this.withMergedRecords(clinicId, {
      patientId,
      familyMemberId: familyMemberId ?? null,
    });
    return this.medicationsService.confirm(
      await this.patientMerges.organisationOf(clinicId),
      subjects,
      medicationId,
      callerId,
    );
  }

  listMedicationsToConfirm(clinicId: string) {
    return this.medicationsService.listAwaitingConfirmation(clinicId);
  }

  async stopMedication(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId: string | undefined,
    medicationId: string,
    reason: string | undefined,
  ) {
    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
    );
    const subjects = await this.withMergedRecords(clinicId, {
      patientId,
      familyMemberId: familyMemberId ?? null,
    });
    return this.medicationsService.stop(
      await this.patientMerges.organisationOf(clinicId),
      subjects,
      medicationId,
      callerId,
      reason,
    );
  }

  /** A patient's own vital target ranges at this practice; saving replaces them all. */
  async saveVitalTargets(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId: string | undefined,
    targets: VitalTargets,
  ) {
    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
    );
    const subject = { patientId, familyMemberId: familyMemberId ?? null };
    await this.patientCare.saveTargets(clinicId, subject, callerId, targets);
    return this.patientCare.targetsOf(clinicId, subject);
  }

  /** Staff recording a patient's CNIC or a family member's B-Form / CNIC. */
  async updatePatientIdentity(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId: string | undefined,
    input: UpdatePatientIdentityInput,
  ): Promise<void> {
    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
    );
    const { nationalId, payer, city } = input;
    const id = nationalId !== undefined ? { nationalId } : {};
    if (familyMemberId) {
      if (nationalId === undefined && payer === undefined) return;
      await this.db
        .update(familyMembers)
        .set({ ...id, ...(payer !== undefined ? { payer } : {}) })
        .where(
          and(
            eq(familyMembers.id, familyMemberId),
            eq(familyMembers.patientId, patientId),
          ),
        );
    } else {
      if (nationalId === undefined && payer === undefined && city === undefined)
        return;
      await this.db
        .update(patients)
        .set({
          ...id,
          ...(payer !== undefined ? { payer } : {}),
          ...(city !== undefined ? { city: city || null } : {}),
        })
        .where(eq(patients.id, patientId));
    }
  }

  /**
   * The front desk registering a patient (the plan's Add patient). Checks
   * CNIC / B-Form and email against existing records first: someone already
   * at this branch is shown, not created again; a patient of another branch
   * of the practice is added to this one, on the record they have; someone
   * registered elsewhere on CareConnect is refused without saying who. A new
   * household gets an account on their email (they set a password later, as
   * invited staff do); linked to a family account, they're added to that account's
   * family. Either way they're this practice's patient from now on.
   */
  async addPatient(clinicId: string, callerId: string, input: AddPatientInput) {
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    const people = await this.patientMerges.practiceSubjects(organisationId);
    const conflict = (
      code: 'exists_here' | 'exists_elsewhere' | 'email_has_account',
      message: string,
      existing?: PracticeSubject,
    ) =>
      new ConflictException({
        statusCode: 409,
        code,
        message,
        existing: existing && {
          patientId: existing.patientId,
          familyMemberId: existing.familyMemberId,
          fullName: existing.fullName,
          mrn: existing.mrn,
        },
      });

    /** The practice's own patient: added to this branch, unless they're here already. */
    const addExisting = async (found: PracticeSubject) => {
      // Merged into another record: that's the one the practice uses.
      const { shownAs } = await this.patientMerges.resolver(organisationId);
      const key = shownAs(careKey(found));
      const person = people.find((p) => careKey(p) === key) ?? found;
      if (await this.isPatientHere(clinicId, person)) {
        throw conflict('exists_here', 'Already registered here', person);
      }
      await this.addToBranch(organisationId, clinicId, callerId, person);
      return {
        patientId: person.patientId,
        familyMemberId: person.familyMemberId,
        mrn: person.mrn,
        fullName: person.fullName,
        alreadyPatient: true,
      };
    };

    const nationalId = input.nationalId ?? null;
    if (nationalId) {
      const known = people.find((p) => p.nationalId === nationalId);
      if (known) return addExisting(known);
      const [elsewhere] = await this.db
        .select({ id: patients.id })
        .from(patients)
        .where(eq(patients.nationalId, nationalId))
        .union(
          this.db
            .select({ id: familyMembers.id })
            .from(familyMembers)
            .where(eq(familyMembers.nationalId, nationalId)),
        )
        .limit(1);
      if (elsewhere) {
        throw conflict(
          'exists_elsewhere',
          'Someone with this CNIC / B-Form already has a CareConnect record',
        );
      }
    }

    let subject: { patientId: string; familyMemberId: string | null };
    let mrn: string;
    if (input.household) {
      const head = people.find(
        (p) => p.patientId === input.household!.patientId && !p.familyMemberId,
      );
      if (!head) {
        throw new NotFoundException(
          'That family account is not at this practice',
        );
      }
      const [member] = await this.db
        .insert(familyMembers)
        .values({
          patientId: head.patientId,
          fullName: input.fullName,
          relationship: input.household.relationship,
          dob: input.dob,
          gender: input.gender,
          nationalId,
          payer: input.payer,
        })
        .returning({ id: familyMembers.id, mrn: familyMembers.mrn });
      subject = { patientId: head.patientId, familyMemberId: member!.id };
      mrn = member!.mrn;
    } else {
      // The email is their sign-in: one account per email.
      const user = await this.accountByEmail(input.email!);
      if (user) {
        const known = people.find(
          (p) => p.patientId === user.id && !p.familyMemberId,
        );
        // A different CNIC is a different person sharing the email.
        const samePerson =
          !nationalId || !known?.nationalId || known.nationalId === nationalId;
        if (known && samePerson) return addExisting(known);
        throw conflict(
          'email_has_account',
          'This email already has a CareConnect account',
        );
      }
      const userId = await this.inviteAccount(input.email!, input.fullName);
      const [patient] = await this.db
        .insert(patients)
        .values({
          id: userId,
          phone: input.phone,
          fullName: input.fullName,
          dob: input.dob,
          gender: input.gender,
          nationalId,
          payer: input.payer,
          city: input.city || null,
          email: input.email,
        })
        .returning({ mrn: patients.mrn });
      subject = { patientId: userId, familyMemberId: null };
      mrn = patient!.mrn;
    }

    await this.addToBranch(organisationId, clinicId, callerId, subject);
    return {
      ...subject,
      mrn,
      fullName: input.fullName,
      alreadyPatient: false,
    };
  }

  /** Puts the practice's patient on this branch's list, visit or not; other branches keep them too. */
  private async addToBranch(
    organisationId: string,
    clinicId: string,
    callerId: string,
    subject: { patientId: string; familyMemberId: string | null },
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(practicePatients)
        .values({
          organisationId,
          patientId: subject.patientId,
          familyMemberId: subject.familyMemberId,
          registeredBranchId: clinicId,
          registeredBy: callerId,
          registeredAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [
            practicePatients.organisationId,
            practicePatients.patientId,
            practicePatients.familyMemberId,
          ],
          // Who registered them first, and where, stays.
          set: {
            registeredBranchId: sql`coalesce(${practicePatients.registeredBranchId}, excluded.registered_branch_id)`,
            registeredBy: sql`coalesce(${practicePatients.registeredBy}, excluded.registered_by)`,
            registeredAt: sql`coalesce(${practicePatients.registeredAt}, excluded.registered_at)`,
          },
        })
        .returning({ id: practicePatients.id });
      await tx
        .insert(practicePatientBranches)
        .values({ practicePatientId: row!.id, clinicId, addedBy: callerId })
        .onConflictDoNothing();
    });
  }

  /**
   * The patients list as CSV, with the same filters as on screen
   * (owner only: "Export data"). Identifiers as the caller sees them.
   */
  async exportPatients(
    clinicId: string,
    callerId: string,
    filters: PatientListQuery,
  ): Promise<{ csv: string; count: number }> {
    const rows = await this.listPatients(clinicId, callerId, filters);
    const cell = (value: string | null | undefined) => {
      let text = value ?? '';
      // A spreadsheet runs a cell starting with these as a formula.
      if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const header = [
      'MRN',
      'Name',
      'Family member of',
      'Date of birth',
      'Sex',
      'CNIC / B-Form',
      'Mobile',
      'Email',
      'City',
      'Payer',
      'Acuity',
      'Status',
      'Primary doctor',
      'Last visit',
    ];
    const lines = rows.map((r) =>
      [
        r.mrn,
        r.fullName,
        r.guardianFullName,
        r.dob,
        r.gender,
        r.nationalId,
        r.phone ? `+${r.phone.replace(/^\+/, '')}` : null,
        r.email,
        r.city,
        r.payer,
        r.acuity,
        r.status,
        r.primaryDoctorName,
        r.lastVisit ? r.lastVisit.toISOString().slice(0, 10) : null,
      ]
        .map(cell)
        .join(','),
    );
    // BOM: Excel otherwise reads Urdu names as mojibake.
    return {
      csv: '\uFEFF' + [header.join(','), ...lines].join('\r\n') + '\r\n',
      count: rows.length,
    };
  }

  /** The side panel's latest vitals for one person (their own or a merged record's), at this branch. */
  async latestVitals(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId?: string,
  ) {
    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
    );
    const subjects = await this.withMergedRecords(clinicId, {
      patientId,
      familyMemberId: familyMemberId ?? null,
    });
    const [row] = await this.db
      .select({
        systolicMmhg: vitals.systolicMmhg,
        diastolicMmhg: vitals.diastolicMmhg,
        pulseBpm: vitals.pulseBpm,
        weightKg: vitals.weightKg,
        temperatureF: vitals.temperatureF,
        glucoseMgDl: vitals.glucoseMgDl,
        spo2Percent: vitals.spo2Percent,
        recordedAt: vitals.createdAt,
      })
      .from(vitals)
      .innerJoin(appointments, eq(appointments.id, vitals.appointmentId))
      .where(
        and(
          eq(appointments.clinicId, clinicId),
          or(...subjects.map((s) => this.isSubject(s))),
        ),
      )
      .orderBy(desc(vitals.createdAt))
      .limit(1);
    return row ?? null;
  }

  /** Possible duplicates at this practice, identifiers masked as on the list. */
  async listDuplicates(clinicId: string, callerId: string) {
    const [pairs, phone, nationalId, email] = await Promise.all([
      this.patientMerges.duplicates(clinicId),
      this.phoneFor(clinicId, callerId),
      this.nationalIdFor(clinicId, callerId),
      this.emailFor(clinicId, callerId),
    ]);
    const show = (p: PracticeSubject) => ({
      ...p,
      nationalId: nationalId(p.nationalId),
      phone: phone(p.phone),
      email: email(p.email),
    });
    return pairs.map((pair) => ({
      a: show(pair.a),
      b: show(pair.b),
      reasons: pair.reasons,
    }));
  }

  /** Both records must be ones this caller may see (a junior doctor: assigned). */
  private async assertCanSee(
    clinicId: string,
    callerId: string,
    subject: Subject,
  ) {
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    const seenHere = (
      await this.patientMerges.practiceSubjects(organisationId)
    ).some((p) => careKey(p) === careKey(subject));
    if (!seenHere) {
      throw new NotFoundException('Patient not found at this practice');
    }
    await this.assertJuniorDoctorAssigned(
      clinicId,
      callerId,
      subject.patientId,
      subject.familyMemberId ?? undefined,
      () => new NotFoundException('Patient not found at this practice'),
    );
  }

  async mergePatients(
    clinicId: string,
    callerId: string,
    kept: Subject,
    merged: Subject,
  ) {
    await this.assertCanSee(clinicId, callerId, kept);
    await this.assertCanSee(clinicId, callerId, merged);
    return this.patientMerges.merge(clinicId, callerId, kept, merged);
  }

  undoPatientMerge(clinicId: string, callerId: string, mergeId: string) {
    return this.patientMerges.undo(clinicId, callerId, mergeId);
  }

  async dismissDuplicate(
    clinicId: string,
    callerId: string,
    a: Subject,
    b: Subject,
  ) {
    await this.assertCanSee(clinicId, callerId, a);
    await this.assertCanSee(clinicId, callerId, b);
    return this.patientMerges.dismiss(clinicId, callerId, a, b);
  }

  listPrimaryDoctors(clinicId: string) {
    return this.patientCare.primaryDoctors(clinicId);
  }

  /**
   * Single patient's non-clinical detail + this clinic's appointment
   * history with them (their own visits only — a family member they've
   * booked for gets their own detail page via getFamilyMemberDetail).
   * Same boundary as listPatients — no diagnosis, notes, or
   * prescriptions — and the patient must have at least one appointment
   * at this clinic (no browsing arbitrary patient IDs).
   */
  async getPatientDetail(
    clinicId: string,
    callerId: string,
    patientId: string,
  ) {
    await this.assertClinicHasTreated(clinicId, callerId, patientId);

    const [patient] = await this.db
      .select({
        patientId: patients.id,
        fullName: patients.fullName,
        mrn: patients.mrn,
        nationalId: patients.nationalId,
        payer: patients.payer,
        city: patients.city,
        phone: patients.phone,
        email: contactEmail,
        gender: patients.gender,
        dob: patients.dob,
        preferredLanguage: patients.preferredLanguage,
      })
      .from(patients)
      .leftJoin(authUsers, eq(authUsers.id, patients.id))
      .where(eq(patients.id, patientId))
      .limit(1);
    if (!patient) {
      throw new NotFoundException('Patient not found at this clinic');
    }

    const familyMembersAtClinic = await this.db
      .select({
        familyMemberId: familyMembers.id,
        fullName: familyMembers.fullName,
        lastVisit: lastAttendedVisit,
      })
      .from(appointments)
      .innerJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(
        and(
          eq(appointments.clinicId, clinicId),
          eq(appointments.patientId, patientId),
          eq(appointments.subjectType, 'family_member'),
        ),
      )
      .groupBy(familyMembers.id, familyMembers.fullName)
      .orderBy(desc(max(appointments.scheduledStart)));

    const subject = { patientId, familyMemberId: null };
    const [phone, nationalId, care, email, favorite] = await Promise.all([
      this.phoneFor(clinicId, callerId),
      this.nationalIdFor(clinicId, callerId),
      this.patientCare.careOf(clinicId, subject),
      this.emailFor(clinicId, callerId),
      this.isFavorite(clinicId, callerId, subject),
    ]);
    return {
      patient: {
        ...patient,
        phone: phone(patient.phone),
        email: email(patient.email),
        nationalId: nationalId(patient.nationalId),
      },
      care,
      favorite,
      ...(await this.mergeView(clinicId, callerId, subject)),
      appointments: await this.visitsOf(clinicId, subject),
      familyMembers: familyMembersAtClinic,
    };
  }

  /**
   * A family member's own detail page — same non-clinical shape as
   * getPatientDetail, scoped to appointments booked for them specifically
   * at this clinic. Contact info still comes from the guardian patient,
   * since family members have no login/phone of their own.
   */
  async getFamilyMemberDetail(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId: string,
  ) {
    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
    );

    const [familyMember] = await this.db
      .select({
        familyMemberId: familyMembers.id,
        fullName: familyMembers.fullName,
        mrn: familyMembers.mrn,
        nationalId: familyMembers.nationalId,
        payer: familyMembers.payer,
        guardianCity: patients.city,
        relationship: familyMembers.relationship,
        gender: familyMembers.gender,
        dob: familyMembers.dob,
        guardianPatientId: patients.id,
        guardianFullName: patients.fullName,
        guardianPhone: patients.phone,
        guardianEmail: contactEmail,
        preferredLanguage: patients.preferredLanguage,
      })
      .from(familyMembers)
      .innerJoin(patients, eq(patients.id, familyMembers.patientId))
      .leftJoin(authUsers, eq(authUsers.id, patients.id))
      .where(
        and(
          eq(familyMembers.id, familyMemberId),
          eq(familyMembers.patientId, patientId),
        ),
      )
      .limit(1);
    if (!familyMember) {
      throw new NotFoundException('Family member not found at this clinic');
    }

    const subject = { patientId, familyMemberId };
    const [phone, nationalId, care, email, favorite] = await Promise.all([
      this.phoneFor(clinicId, callerId),
      this.nationalIdFor(clinicId, callerId),
      this.patientCare.careOf(clinicId, subject),
      this.emailFor(clinicId, callerId),
      this.isFavorite(clinicId, callerId, subject),
    ]);
    return {
      familyMember: {
        ...familyMember,
        guardianPhone: phone(familyMember.guardianPhone),
        guardianEmail: email(familyMember.guardianEmail),
        nationalId: nationalId(familyMember.nationalId),
      },
      care,
      favorite,
      ...(await this.mergeView(clinicId, callerId, subject)),
      appointments: await this.visitsOf(clinicId, subject),
    };
  }

  /**
   * All of a patient's (or, scoped separately below, a family member's)
   * vault records — not just ones linked to a specific appointment. Any
   * clinic the patient has visited can see everything in their record
   * type list (prescriptions, lab reports, other documents), same as a
   * real clinic front desk pulling a patient's file. Owner only, same
   * sensitivity as clinical_notes.
   */
  async getPatientRecords(
    clinicId: string,
    callerId: string,
    patientId: string,
  ) {
    await this.assertClinicHasTreated(clinicId, callerId, patientId);

    return this.db
      .select({
        id: patientRecords.id,
        fileName: patientRecords.fileName,
        recordType: patientRecords.recordType,
        source: patientRecords.source,
        mimeType: patientRecords.mimeType,
        linkedAppointmentId: patientRecords.linkedAppointmentId,
        createdAt: patientRecords.createdAt,
      })
      .from(patientRecords)
      .where(
        and(
          eq(patientRecords.patientId, patientId),
          eq(patientRecords.subjectType, 'self'),
        ),
      )
      .orderBy(desc(patientRecords.createdAt));
  }

  async getFamilyMemberRecords(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId: string,
  ) {
    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
    );

    return this.db
      .select({
        id: patientRecords.id,
        fileName: patientRecords.fileName,
        recordType: patientRecords.recordType,
        source: patientRecords.source,
        mimeType: patientRecords.mimeType,
        linkedAppointmentId: patientRecords.linkedAppointmentId,
        createdAt: patientRecords.createdAt,
      })
      .from(patientRecords)
      .where(
        and(
          eq(patientRecords.patientId, patientId),
          eq(patientRecords.familyMemberId, familyMemberId),
        ),
      )
      .orderBy(desc(patientRecords.createdAt));
  }

  /**
   * The clinical half of a record's timeline: notes, prescriptions and
   * readings from this branch's visits (a merged record's too, like the
   * visit list), and the patient's own records. The visits themselves come
   * with the patient's details, which the front desk sees without
   * viewRecords.
   */
  async getTimeline(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId?: string,
  ) {
    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
    );
    const subjects = await this.withMergedRecords(clinicId, {
      patientId,
      familyMemberId: familyMemberId ?? null,
    });
    const atThisBranch = and(
      eq(appointments.clinicId, clinicId),
      or(...subjects.map((s) => this.isSubject(s))),
    );
    const [visits, readings, records, targets] = await Promise.all([
      this.db
        .select({
          appointmentId: appointments.id,
          patientId: appointments.patientId,
          familyMemberId: appointments.familyMemberId,
          practitionerId: appointments.practitionerId,
        })
        .from(appointments)
        .where(atThisBranch),
      this.db
        .select({
          appointmentId: vitals.appointmentId,
          at: vitals.createdAt,
          systolicMmhg: vitals.systolicMmhg,
          diastolicMmhg: vitals.diastolicMmhg,
          pulseBpm: vitals.pulseBpm,
          weightKg: vitals.weightKg,
          temperatureF: vitals.temperatureF,
          glucoseMgDl: vitals.glucoseMgDl,
          spo2Percent: vitals.spo2Percent,
          recordedByName: staffNameAt(clinicId, vitals.recordedBy),
        })
        .from(vitals)
        .innerJoin(appointments, eq(appointments.id, vitals.appointmentId))
        .where(atThisBranch)
        .orderBy(desc(vitals.createdAt)),
      Promise.all(subjects.map((s) => this.recordsOf(clinicId, callerId, s))),
      this.patientCare.targetsOf(clinicId, {
        patientId,
        familyMemberId: familyMemberId ?? null,
      }),
    ]);
    const { notes, prescriptions } = await this.clinicalService.listForTimeline(
      callerId,
      clinicId,
      visits,
    );
    return {
      notes,
      prescriptions,
      readings,
      records: records.flat(),
      targets,
    };
  }

  /** One person's files, or none if the caller couldn't open them (a merged record not seen here, or not assigned to them). */
  private async recordsOf(clinicId: string, callerId: string, s: Subject) {
    try {
      return await (s.familyMemberId
        ? this.getFamilyMemberRecords(
            clinicId,
            callerId,
            s.patientId,
            s.familyMemberId,
          )
        : this.getPatientRecords(clinicId, callerId, s.patientId));
    } catch (error) {
      if (error instanceof NotFoundException) return [];
      throw error;
    }
  }

  async getRecordSignedUrl(
    clinicId: string,
    callerId: string,
    recordId: string,
  ): Promise<{ url: string }> {
    const [record] = await this.db
      .select({
        patientId: patientRecords.patientId,
        subjectType: patientRecords.subjectType,
        familyMemberId: patientRecords.familyMemberId,
      })
      .from(patientRecords)
      .where(eq(patientRecords.id, recordId))
      .limit(1);
    if (!record) {
      throw new NotFoundException('Record not found');
    }

    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      record.patientId,
      record.subjectType === 'family_member' && record.familyMemberId
        ? record.familyMemberId
        : undefined,
    );
    return this.vaultService.getSignedUrlForRecordUnchecked(recordId);
  }

  /**
   * Allergies/conditions/blood-group/active-medications — read/write for
   * any clinic that's actually treated this patient, gated one notch
   * tighter than the plain record list (owner/junior_doctor's
   * 'clinicalNotes' permission for writes, not just 'viewRecords'), since
   * editing someone's allergy list is clinical judgment, not just viewing
   * a file.
   */
  async getPatientMedicalSummary(
    clinicId: string,
    callerId: string,
    patientId: string,
  ) {
    await this.assertClinicHasTreated(clinicId, callerId, patientId);
    return this.medicalSummaryService.get(patientId, 'self');
  }

  async upsertPatientMedicalSummary(
    clinicId: string,
    patientId: string,
    updatedBy: string,
    input: UpsertMedicalSummaryInput,
  ) {
    await this.assertClinicHasTreated(clinicId, updatedBy, patientId);
    return this.medicalSummaryService.upsert(
      patientId,
      'self',
      undefined,
      updatedBy,
      input,
    );
  }

  async getFamilyMemberMedicalSummary(
    clinicId: string,
    callerId: string,
    patientId: string,
    familyMemberId: string,
  ) {
    await this.assertClinicHasTreated(
      clinicId,
      callerId,
      patientId,
      familyMemberId,
    );
    return this.medicalSummaryService.get(
      patientId,
      'family_member',
      familyMemberId,
    );
  }

  async upsertFamilyMemberMedicalSummary(
    clinicId: string,
    patientId: string,
    familyMemberId: string,
    updatedBy: string,
    input: UpsertMedicalSummaryInput,
  ) {
    await this.assertClinicHasTreated(
      clinicId,
      updatedBy,
      patientId,
      familyMemberId,
    );
    return this.medicalSummaryService.upsert(
      patientId,
      'family_member',
      familyMemberId,
      updatedBy,
      input,
    );
  }

  /**
   * Today's appointment list — the clinic dashboard's default landing
   * screen, as a queue board: still to arrive, each checked-in patient at
   * their visit stage, and the visits finished today. Cancelled and
   * no-show ones would only clutter it (and a "Check in" button on a
   * cancelled appointment would be actively misleading, not just noise).
   * A junior doctor only sees their assigned patients.
   */
  listToday(clinicId: string, callerId: string) {
    return this.listDay(clinicId, callerId, toClinicDateString(new Date()), [
      'booked',
      'checked_in',
      'completed',
    ]);
  }

  /**
   * The front desk's appointments for a day, no-shows and cancellations
   * included. Requests nobody has accepted yet aren't appointments: they're
   * answered on the Schedule.
   */
  listDeskDay(clinicId: string, callerId: string, date: string) {
    return this.listDay(clinicId, callerId, date, [
      'booked',
      'checked_in',
      'completed',
      'no_show',
      'cancelled',
    ]);
  }

  private async listDay(
    clinicId: string,
    callerId: string,
    date: string,
    statuses: AppointmentStatus[],
  ) {
    const assignedOnly = await this.assignedOnly(
      clinicId,
      callerId,
      appointments,
    );
    // The clinic's day (Asia/Karachi), not the database's UTC one: a 2 am
    // PKT visit belongs to today, not yesterday.
    const dayStart = clinicDateTime(date, '00:00');
    const dayEnd = new Date(dayStart.getTime() + DAY_MS);

    const phone = await this.phoneFor(clinicId, callerId);
    const email = await this.emailFor(clinicId, callerId);
    const rows = await this.db
      .select({
        appointmentId: appointments.id,
        scheduledStart: appointments.scheduledStart,
        status: appointments.status,
        visitStage: appointments.visitStage,
        stageChangedAt: appointments.stageChangedAt,
        visitType: appointments.visitType,
        visitAddress: appointments.visitAddress,
        reason: appointments.reason,
        fee: appointments.fee,
        practitionerId: appointments.practitionerId,
        practitionerFullName: practitioners.fullName,
        tokenPrefix: practitionerClinic.tokenPrefix,
        tokenNumber: appointments.tokenNumber,
        triageFlags: appointments.triageFlags,
        payer: appointments.payer,
        collectPayment: appointments.collectPayment,
        patientId: patients.id,
        familyMemberId: appointments.familyMemberId,
        // Who the visit is for: the family member, or the account holder.
        patientFullName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
        patientMrn: sql<string>`coalesce(${familyMembers.mrn}, ${patients.mrn})`,
        patientDob: sql<
          string | null
        >`case when ${appointments.familyMemberId} is null then ${patients.dob} else ${familyMembers.dob} end`,
        patientGender: sql<
          string | null
        >`case when ${appointments.familyMemberId} is null then ${patients.gender} else ${familyMembers.gender} end`,
        // The check-in wizard's starting choice of who pays.
        usualPayer: sql<
          string | null
        >`case when ${appointments.familyMemberId} is null then ${patients.payer} else ${familyMembers.payer} end`,
        patientPhone: patients.phone,
        patientEmail: contactEmail,
        patientHasEmail: sql<boolean>`${contactEmail} is not null`,
        // Messages go to app accounts only.
        patientHasAccount: sql<boolean>`${authUsers.id} is not null`,
      })
      .from(appointments)
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .leftJoin(
        practitionerClinic,
        and(
          eq(practitionerClinic.practitionerId, appointments.practitionerId),
          eq(practitionerClinic.clinicId, appointments.clinicId),
        ),
      )
      .leftJoin(authUsers, eq(authUsers.id, patients.id))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(
        and(
          eq(appointments.clinicId, clinicId),
          gte(appointments.scheduledStart, dayStart),
          lt(appointments.scheduledStart, dayEnd),
          inArray(appointments.status, statuses),
          assignedOnly,
        ),
      )
      .orderBy(appointments.scheduledStart);
    return rows.map(({ tokenPrefix, ...row }) => ({
      ...row,
      token: formatVisitToken(tokenPrefix, row.tokenNumber),
      patientPhone: phone(row.patientPhone),
      patientEmail: email(row.patientEmail),
    }));
  }

  /**
   * Patients waiting for a slot to free up at this clinic — the front-desk
   * "someone is calling, nothing suits, put them on the list" screen. Only
   * still-active entries (waiting/offered); converted/expired/cancelled
   * ones are done, cluttering the desk view with nothing to act on.
   * A junior doctor only sees their assigned patients.
   */
  async listClinicWaitlist(clinicId: string, callerId: string) {
    const assignedOnly = await this.assignedOnly(
      clinicId,
      callerId,
      waitlistEntries,
    );
    const [phone, email] = await Promise.all([
      this.phoneFor(clinicId, callerId),
      this.emailFor(clinicId, callerId),
    ]);
    const rows = await this.db
      .select({
        id: waitlistEntries.id,
        practitionerId: waitlistEntries.practitionerId,
        practitionerFullName: practitioners.fullName,
        patientId: patients.id,
        patientFullName: patients.fullName,
        patientPhone: patients.phone,
        patientEmail: contactEmail,
        subjectType: waitlistEntries.subjectType,
        familyMemberFullName: familyMembers.fullName,
        requestedDate: waitlistEntries.requestedDate,
        status: waitlistEntries.status,
        createdAt: waitlistEntries.createdAt,
      })
      .from(waitlistEntries)
      .innerJoin(
        practitioners,
        eq(practitioners.id, waitlistEntries.practitionerId),
      )
      .innerJoin(patients, eq(patients.id, waitlistEntries.patientId))
      .leftJoin(authUsers, eq(authUsers.id, patients.id))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, waitlistEntries.familyMemberId),
      )
      .where(
        and(
          eq(waitlistEntries.clinicId, clinicId),
          inArray(waitlistEntries.status, ['waiting', 'offered']),
          assignedOnly,
        ),
      )
      .orderBy(waitlistEntries.requestedDate, waitlistEntries.createdAt);
    return rows.map((row) => ({
      ...row,
      patientPhone: phone(row.patientPhone),
      patientEmail: email(row.patientEmail),
    }));
  }

  async checkIn(clinicId: string, input: CheckInAppointmentInput) {
    const [appointment] = await this.db
      .select({
        id: appointments.id,
        clinicId: appointments.clinicId,
        status: appointments.status,
        scheduledStart: appointments.scheduledStart,
      })
      .from(appointments)
      .where(eq(appointments.id, input.appointmentId))
      .limit(1);
    if (!appointment) {
      throw new NotFoundException('Appointment not found');
    }
    if (appointment.clinicId !== clinicId) {
      throw new ForbiddenException(
        'This appointment does not belong to this clinic',
      );
    }
    if (appointment.status !== 'booked') {
      throw new BadRequestException(
        `Cannot check in an appointment with status "${appointment.status}"`,
      );
    }
    // Tokens count per clinic day: a booking for another day can't take
    // today's place in the queue (or that day's number early).
    if (
      toClinicDateString(appointment.scheduledStart) !==
      toClinicDateString(new Date())
    ) {
      throw new BadRequestException({
        code: 'not_today',
        message: "Only today's bookings can be checked in",
      });
    }

    // The token (and the Waiting stage) come from triggers: see
    // 0044_visit_tokens.sql and 0043_visit_stages.sql. Guarded on booked,
    // so two desks can't both check the same patient in.
    const [row] = await this.db
      .update(appointments)
      .set({
        status: 'checked_in',
        ...(input.reason !== undefined && { reason: input.reason || null }),
        ...(input.triageFlags !== undefined && {
          triageFlags: input.triageFlags,
        }),
        ...(input.consent && { consentedAt: new Date() }),
        ...(input.payer !== undefined && { payer: input.payer }),
        ...(input.collectPayment !== undefined && {
          collectPayment: input.collectPayment,
        }),
      })
      .where(
        and(
          eq(appointments.id, input.appointmentId),
          eq(appointments.status, 'booked'),
        ),
      )
      .returning();
    if (!row) {
      throw new ConflictException({
        code: 'already_checked_in',
        message: 'Someone else has just checked this patient in',
      });
    }
    const token = await this.tokenSlip(row);

    // Awaited: Vercel can freeze the function once the response is sent.
    await this.eventEmitter.emitAsync(
      EVENT_PATIENT_CHECKED_IN,
      new PatientCheckedInEvent(
        {
          appointmentId: row.id,
          patientId: row.patientId,
          practitionerId: row.practitionerId,
          clinicId: row.clinicId,
          scheduledStart: row.scheduledStart,
        },
        token.token,
      ),
    );
    return { ...row, ...token };
  }

  /**
   * What goes on the token slip besides the patient: the token ("A-012"),
   * how many of the doctor's patients are still ahead (waiting, at vitals
   * or ready) and a rough wait: one slot each. The queue goes by token,
   * except that urgent patients (any triage flag) go first: an urgent
   * patient has only earlier urgent ones ahead, anyone else has every
   * urgent patient ahead too.
   */
  private async tokenSlip(row: {
    practitionerId: string;
    clinicId: string;
    scheduledStart: Date;
    tokenNumber: number | null;
    triageFlags: string[];
  }) {
    const [practice] = await this.db
      .select({
        tokenPrefix: practitionerClinic.tokenPrefix,
        slotLengthMinutes: practitionerClinic.slotLengthMinutes,
        status: practitionerClinic.status,
        statusMinutes: practitionerClinic.statusMinutes,
        statusChangedAt: practitionerClinic.statusChangedAt,
      })
      .from(practitionerClinic)
      .where(
        and(
          eq(practitionerClinic.practitionerId, row.practitionerId),
          eq(practitionerClinic.clinicId, row.clinicId),
        ),
      )
      .limit(1);
    const dayStart = clinicDateTime(
      toClinicDateString(row.scheduledStart),
      '00:00',
    );
    const [ahead] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(appointments)
      .where(
        and(
          eq(appointments.practitionerId, row.practitionerId),
          eq(appointments.clinicId, row.clinicId),
          eq(appointments.status, 'checked_in'),
          inArray(appointments.visitStage, ['waiting', 'vitals', 'ready']),
          gte(appointments.scheduledStart, dayStart),
          lt(
            appointments.scheduledStart,
            new Date(dayStart.getTime() + DAY_MS),
          ),
          row.triageFlags.length > 0
            ? and(isUrgent, lt(appointments.tokenNumber, row.tokenNumber ?? 0))
            : or(isUrgent, lt(appointments.tokenNumber, row.tokenNumber ?? 0)),
        ),
      );
    const patientsAhead = ahead?.count ?? 0;
    return {
      token: formatVisitToken(practice?.tokenPrefix ?? null, row.tokenNumber),
      patientsAhead,
      // Plus however late the doctor is running, or the rest of their break.
      estimatedWaitMinutes:
        patientsAhead * (practice?.slotLengthMinutes ?? 0) +
        (practice ? doctorDelayMinutes(practice) : 0),
    };
  }

  /**
   * Emails a checked-in patient their token slip (the wizard's "Send by
   * email"): to the email on their record, else their sign-in email. Not
   * held for quiet hours: they're at the desk.
   */
  async emailVisitToken(
    clinicId: string,
    callerId: string,
    appointmentId: string,
  ) {
    const [row] = await this.db
      .select({
        clinicId: appointments.clinicId,
        status: appointments.status,
        patientId: appointments.patientId,
        familyMemberId: appointments.familyMemberId,
        practitionerId: appointments.practitionerId,
        scheduledStart: appointments.scheduledStart,
        tokenNumber: appointments.tokenNumber,
        triageFlags: appointments.triageFlags,
        patientName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
        email: sql<
          string | null
        >`coalesce(${patients.email}, ${authUsers.email})`,
        locale: patients.preferredLanguage,
        practitionerName: practitioners.fullName,
        clinicName: clinics.name,
      })
      .from(appointments)
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .leftJoin(authUsers, eq(authUsers.id, patients.id))
      .innerJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    if (!row || row.clinicId !== clinicId) {
      throw new NotFoundException('Appointment not found at this clinic');
    }
    await this.assertJuniorDoctorAssigned(
      clinicId,
      callerId,
      row.patientId,
      row.familyMemberId,
      () => new NotFoundException('Appointment not found at this clinic'),
    );
    if (row.status !== 'checked_in' || row.tokenNumber === null) {
      throw new ConflictException({
        code: 'not_checked_in',
        message: 'This patient is not checked in',
      });
    }
    if (!row.email) {
      throw new ConflictException({
        code: 'no_email',
        message: 'No email on file for this patient',
      });
    }

    const slip = await this.tokenSlip(row);
    const results = await this.notifications.dispatch({
      eventType: 'visit.token_emailed',
      templateKey: 'visit_token',
      recipient: { userId: row.patientId, email: row.email },
      payload: {
        clinicName: row.clinicName,
        token: slip.token ?? '',
        practitionerName: row.practitionerName,
        patientName: row.patientName,
        ahead: String(slip.patientsAhead),
        minutes: String(slip.estimatedWaitMinutes),
      },
      locale: toNotificationLocale(row.locale),
      relatedAppointmentId: appointmentId,
      clinicId,
      bypassQuietHours: true,
      channels: ['email'],
    });
    if (results[0]?.status !== 'sent') {
      throw new ServiceUnavailableException({
        code: 'email_failed',
        message: 'The email could not be sent',
      });
    }
    return { sentTo: maskEmail(row.email) };
  }

  /**
   * Moves a checked-in patient along the queue board (waiting, vitals,
   * ready, with the doctor, billing); "done" completes the visit. Any
   * stage can be picked, so a wrong click can be put right. With `from`,
   * a patient someone else has just moved is left where they put them.
   */
  async moveVisitStage(
    clinicId: string,
    callerId: string,
    appointmentId: string,
    input: MoveVisitStageInput,
  ) {
    const [appointment] = await this.db
      .select({
        clinicId: appointments.clinicId,
        patientId: appointments.patientId,
        familyMemberId: appointments.familyMemberId,
      })
      .from(appointments)
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    if (!appointment || appointment.clinicId !== clinicId) {
      throw new NotFoundException('Appointment not found at this clinic');
    }
    await this.assertJuniorDoctorAssigned(
      clinicId,
      callerId,
      appointment.patientId,
      appointment.familyMemberId,
      () => new NotFoundException('Appointment not found at this clinic'),
    );

    // Guarded on the row as it is now, so two desks can't both move the
    // same patient from what each saw. The stage itself (and when it
    // changed) is kept by a trigger: see 0043_visit_stages.sql.
    const { stage } = input;
    const move = async (db: Pick<Database, 'update'>) => {
      const [moved] = await db
        .update(appointments)
        .set(stage === 'done' ? { status: 'completed' } : { visitStage: stage })
        .where(
          and(
            eq(appointments.id, appointmentId),
            eq(appointments.status, 'checked_in'),
            input.from ? eq(appointments.visitStage, input.from) : undefined,
          ),
        )
        .returning();
      return moved;
    };
    // Finishing ends the invoice too (it can't change or take payments
    // after): not while the patient still owes anything. Billing takes the
    // payment, and finishes the visit as it does.
    const row =
      stage === 'done'
        ? await this.billing.finishUnpaid(
            clinicId,
            appointmentId,
            callerId,
            move,
          )
        : await move(this.db);
    if (row) {
      return row;
    }
    const [now] = await this.db
      .select({ status: appointments.status })
      .from(appointments)
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    throw new ConflictException(
      now?.status === 'checked_in'
        ? {
            code: 'stage_changed',
            message: 'Someone else has just moved this patient',
          }
        : {
            code: 'not_checked_in',
            message: 'This patient is not checked in',
          },
    );
  }

  /**
   * Owner-only management of the assignment gate itself (see
   * assertClinicHasTreated) — patient names resolved here for display,
   * not returned by the assignment-consuming methods above, which never
   * need the junior doctor's own identity.
   */
  listPatientAssignments(clinicId: string) {
    return this.db
      .select({
        id: patientAssignments.id,
        juniorDoctorUserId: patientAssignments.juniorDoctorUserId,
        juniorDoctorFullName: practitioners.fullName,
        patientId: patientAssignments.patientId,
        patientFullName: patients.fullName,
        familyMemberId: patientAssignments.familyMemberId,
        familyMemberFullName: familyMembers.fullName,
        createdAt: patientAssignments.createdAt,
      })
      .from(patientAssignments)
      .innerJoin(
        practitioners,
        eq(practitioners.id, patientAssignments.juniorDoctorUserId),
      )
      .innerJoin(patients, eq(patients.id, patientAssignments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, patientAssignments.familyMemberId),
      )
      .where(eq(patientAssignments.clinicId, clinicId))
      .orderBy(desc(patientAssignments.createdAt));
  }

  async assignPatient(
    clinicId: string,
    assignedBy: string,
    juniorDoctorUserId: string,
    patientId: string,
    familyMemberId: string | undefined,
  ) {
    const [juniorDoctor] = await this.db
      .select({ id: clinicStaff.id })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, juniorDoctorUserId),
          eq(clinicStaff.role, 'junior_doctor'),
          eq(clinicStaff.status, 'active'),
        ),
      )
      .limit(1);
    if (!juniorDoctor) {
      throw new NotFoundException(
        'No active junior doctor with that id at this clinic',
      );
    }
    const [hasVisited] = await this.db
      .select({ id: appointments.id })
      .from(appointments)
      .where(
        and(
          eq(appointments.clinicId, clinicId),
          eq(appointments.patientId, patientId),
          familyMemberId
            ? eq(appointments.familyMemberId, familyMemberId)
            : eq(appointments.subjectType, 'self'),
        ),
      )
      .limit(1);
    if (!hasVisited) {
      throw new NotFoundException(
        familyMemberId
          ? 'Family member not found at this clinic'
          : 'Patient not found at this clinic',
      );
    }
    const [existing] = await this.db
      .select({ id: patientAssignments.id })
      .from(patientAssignments)
      .where(
        and(
          eq(patientAssignments.clinicId, clinicId),
          eq(patientAssignments.juniorDoctorUserId, juniorDoctorUserId),
          eq(patientAssignments.patientId, patientId),
          familyMemberId
            ? eq(patientAssignments.familyMemberId, familyMemberId)
            : isNull(patientAssignments.familyMemberId),
        ),
      )
      .limit(1);
    if (existing) {
      throw new ConflictException('Already assigned to this junior doctor');
    }

    const [row] = await this.db
      .insert(patientAssignments)
      .values({
        clinicId,
        juniorDoctorUserId,
        patientId,
        subjectType: familyMemberId ? 'family_member' : 'self',
        familyMemberId: familyMemberId ?? null,
        assignedBy,
      })
      .returning();
    return row;
  }

  async unassignPatient(clinicId: string, assignmentId: string) {
    const [row] = await this.db
      .delete(patientAssignments)
      .where(
        and(
          eq(patientAssignments.id, assignmentId),
          eq(patientAssignments.clinicId, clinicId),
        ),
      )
      .returning({
        id: patientAssignments.id,
        juniorDoctorUserId: patientAssignments.juniorDoctorUserId,
        patientId: patientAssignments.patientId,
        familyMemberId: patientAssignments.familyMemberId,
      });
    if (!row) {
      throw new NotFoundException('Assignment not found');
    }
    return row;
  }

  /** Shared by recordVitals/getVitals: confirm the appointment is this clinic's. */
  private async getAppointmentForVitals(
    clinicId: string,
    appointmentId: string,
  ) {
    const [appointment] = await this.db
      .select({
        clinicId: appointments.clinicId,
        patientId: appointments.patientId,
        familyMemberId: appointments.familyMemberId,
      })
      .from(appointments)
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    if (!appointment || appointment.clinicId !== clinicId) {
      throw new NotFoundException('Appointment not found at this clinic');
    }
    return appointment;
  }

  /**
   * One row per appointment — "save vitals" replaces the whole reading,
   * it isn't an append-only log (see the vitals table's own doc comment).
   */
  async recordVitals(
    clinicId: string,
    appointmentId: string,
    recordedBy: string,
    input: RecordVitalsInput,
  ) {
    const appointment = await this.getAppointmentForVitals(
      clinicId,
      appointmentId,
    );
    await this.assertJuniorDoctorAssigned(
      clinicId,
      recordedBy,
      appointment.patientId,
      appointment.familyMemberId,
      () => new NotFoundException('Appointment not found at this clinic'),
    );
    // Only the fields actually present in this save are written — a
    // partial re-save (e.g. correcting just the pulse) must not clear out
    // measurements taken earlier and already saved for this appointment.
    const measurements: Partial<typeof vitals.$inferInsert> = {};
    if (input.systolicMmhg !== undefined)
      measurements.systolicMmhg = input.systolicMmhg;
    if (input.diastolicMmhg !== undefined)
      measurements.diastolicMmhg = input.diastolicMmhg;
    if (input.pulseBpm !== undefined) measurements.pulseBpm = input.pulseBpm;
    if (input.weightKg !== undefined)
      measurements.weightKg = String(input.weightKg);
    if (input.temperatureF !== undefined)
      measurements.temperatureF = String(input.temperatureF);
    if (input.glucoseMgDl !== undefined)
      measurements.glucoseMgDl = input.glucoseMgDl;
    if (input.spo2Percent !== undefined)
      measurements.spo2Percent = input.spo2Percent;

    // What the readings are judged by: the targets on the record the visit
    // shows on (its own, or the one it was merged into), else the usual ranges.
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    const { shownAs, mergedHere } =
      await this.patientMerges.resolver(organisationId);
    const record = subjectFromKey(shownAs(careKey(appointment)));
    const people = [
      record,
      ...(mergedHere.get(careKey(record)) ?? []).map((m) => m.merged),
    ];
    const [targets, dob, alerting] = await Promise.all([
      this.patientCare.targetsOf(clinicId, record),
      this.dobOf(record),
      this.alertRules.forVitals(organisationId),
    ]);
    const adult = isAdultOn(dob, toClinicDateString(new Date()));

    // One transaction, so the Today page's live signal comes once the
    // alert is saved too.
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(vitals)
        .values({ appointmentId, recordedBy, ...measurements })
        .onConflictDoUpdate({
          target: vitals.appointmentId,
          set: { ...measurements, recordedBy, updatedAt: new Date() },
        })
        .returning();
      // Vitals taken: the patient is ready for the doctor.
      await tx
        .update(appointments)
        .set({ visitStage: 'ready' })
        .where(
          and(
            eq(appointments.id, appointmentId),
            inArray(appointments.visitStage, ['waiting', 'vitals']),
          ),
        );

      // Judged on the whole saved check, not only what this save changed.
      const readings = alerting.outsideRange
        ? outOfRange(row!, targets, adult)
        : [];
      // Their checks before this one at any branch, for the rules that look back.
      const earlier =
        alerting.rules.length === 0
          ? []
          : await tx
              .select({ check: vitals })
              .from(vitals)
              .innerJoin(
                appointments,
                eq(appointments.id, vitals.appointmentId),
              )
              .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
              .where(
                and(
                  eq(clinics.organisationId, organisationId),
                  or(...people.map((s) => this.isSubject(s))),
                  ne(vitals.appointmentId, appointmentId),
                  lt(vitals.createdAt, row!.createdAt),
                ),
              )
              .orderBy(desc(vitals.createdAt))
              .limit(EARLIER_CHECKS);
      const dated = (check: typeof vitals.$inferSelect) => ({
        ...check,
        day: toClinicDateString(check.createdAt),
      });
      const hits = ruleHits(
        alerting.rules,
        dated(row!),
        earlier.map(({ check }) => dated(check)),
        adult,
      );
      const [open] = await tx
        .select({
          readings: vitalAlerts.readings,
          ruleHits: vitalAlerts.ruleHits,
        })
        .from(vitalAlerts)
        .where(eq(vitalAlerts.appointmentId, appointmentId))
        .limit(1);
      if (readings.length === 0 && hits.length === 0) {
        // Corrected (a typo, say): an alert nobody has acted on goes.
        await tx
          .delete(vitalAlerts)
          .where(
            and(
              eq(vitalAlerts.appointmentId, appointmentId),
              isNull(vitalAlerts.acknowledgedAt),
            ),
          );
        return row;
      }
      if (
        open &&
        sameReadings(open.readings, readings) &&
        sameHits(open.ruleHits, hits)
      ) {
        return row;
      }
      // New, or alerting in a new way: open (again) for the doctor.
      await tx
        .insert(vitalAlerts)
        .values({
          organisationId,
          branchId: clinicId,
          appointmentId,
          ...record,
          readings,
          ruleHits: hits,
        })
        .onConflictDoUpdate({
          target: vitalAlerts.appointmentId,
          set: {
            readings,
            ruleHits: hits,
            raisedAt: new Date(),
            acknowledgedAt: null,
            acknowledgedBy: null,
            acknowledgeNote: null,
          },
        });
      // High acuity at the practice, as if a clinician had set it. Never
      // lowered here: only staff decide the patient is out of danger.
      await tx
        .insert(practicePatients)
        .values({
          organisationId,
          ...record,
          acuity: 'high',
          updatedBy: recordedBy,
        })
        .onConflictDoUpdate({
          target: [
            practicePatients.organisationId,
            practicePatients.patientId,
            practicePatients.familyMemberId,
          ],
          set: { acuity: 'high', updatedBy: recordedBy, updatedAt: new Date() },
          setWhere: sql`${practicePatients.acuity} is distinct from 'high'`,
        });
      return row;
    });
  }

  /** A person's date of birth, for which usual ranges apply. */
  private async dobOf(subject: Subject): Promise<string | null> {
    const [row] = subject.familyMemberId
      ? await this.db
          .select({ dob: familyMembers.dob })
          .from(familyMembers)
          .where(eq(familyMembers.id, subject.familyMemberId))
          .limit(1)
      : await this.db
          .select({ dob: patients.dob })
          .from(patients)
          .where(eq(patients.id, subject.patientId))
          .limit(1);
    return row?.dob ?? null;
  }

  /** Open alerts at this branch, newest first. A junior doctor sees only their assigned patients'. */
  listVitalAlerts(clinicId: string, callerId: string) {
    return this.alertsAt(
      clinicId,
      callerId,
      isNull(vitalAlerts.acknowledgedAt),
      desc(vitalAlerts.raisedAt),
    );
  }

  /** What was acknowledged lately: who, when, and what they did about it. */
  listAcknowledgedAlerts(clinicId: string, callerId: string) {
    return this.alertsAt(
      clinicId,
      callerId,
      gte(
        vitalAlerts.acknowledgedAt,
        new Date(Date.now() - ACKNOWLEDGED_FOR_DAYS * DAY_MS),
      ),
      desc(vitalAlerts.acknowledgedAt),
    );
  }

  /**
   * Only alerts about patients assigned to the caller, if they're a junior
   * doctor. Assignments are to the person a visit was for, which after a
   * merge isn't the record the alert is on.
   */
  private assignedAlerts(clinicId: string, callerId: string) {
    const visit = (column: AnyColumn) =>
      sql`(select ${column} from ${appointments} where ${appointments.id} = coalesce(${vitalAlerts.appointmentId}, ${vitalAlerts.preVisitAppointmentId}))`;
    return this.assignedOnly(clinicId, callerId, {
      patientId: sql`coalesce(${visit(appointments.patientId)}, ${vitalAlerts.patientId})`,
      familyMemberId: sql`case when ${vitalAlerts.medicationId} is not null then ${vitalAlerts.familyMemberId} else ${visit(appointments.familyMemberId)} end`,
    });
  }

  private async alertsAt(
    clinicId: string,
    callerId: string,
    which: SQL,
    order: SQL,
  ) {
    const [assigned, phone] = await Promise.all([
      this.assignedAlerts(clinicId, callerId),
      this.phoneFor(clinicId, callerId),
    ]);
    const rows = await this.db
      .select({
        id: vitalAlerts.id,
        patientId: vitalAlerts.patientId,
        familyMemberId: vitalAlerts.familyMemberId,
        fullName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
        mrn: sql<string>`coalesce(${familyMembers.mrn}, ${patients.mrn})`,
        dob: sql<
          string | null
        >`case when ${vitalAlerts.familyMemberId} is null then ${patients.dob} else ${familyMembers.dob} end`,
        gender: sql<
          string | null
        >`case when ${vitalAlerts.familyMemberId} is null then ${patients.gender} else ${familyMembers.gender} end`,
        readings: vitalAlerts.readings,
        ruleHits: vitalAlerts.ruleHits,
        raisedAt: vitalAlerts.raisedAt,
        acknowledgedAt: vitalAlerts.acknowledgedAt,
        acknowledgedByName: staffNameAt(clinicId, vitalAlerts.acknowledgedBy),
        acknowledgeNote: vitalAlerts.acknowledgeNote,
        doctorName: practitioners.fullName,
        recordedByName: staffNameAt(clinicId, vitals.recordedBy),
        preVisitAppointmentId: vitalAlerts.preVisitAppointmentId,
        // A red flag needs a call: a family member's is the account's number.
        phone: sql<
          string | null
        >`case when ${vitalAlerts.preVisitAppointmentId} is not null then ${patients.phone} end`,
      })
      .from(vitalAlerts)
      .leftJoin(
        appointments,
        eq(
          appointments.id,
          sql`coalesce(${vitalAlerts.appointmentId}, ${vitalAlerts.preVisitAppointmentId})`,
        ),
      )
      .innerJoin(patients, eq(patients.id, vitalAlerts.patientId))
      .leftJoin(familyMembers, eq(familyMembers.id, vitalAlerts.familyMemberId))
      .leftJoin(
        practitioners,
        eq(practitioners.id, appointments.practitionerId),
      )
      .leftJoin(vitals, eq(vitals.appointmentId, vitalAlerts.appointmentId))
      .where(and(eq(vitalAlerts.branchId, clinicId), which, assigned))
      .orderBy(order)
      .limit(MAX_ALERTS);
    return rows.map((row) => ({ ...row, phone: phone(row.phone) }));
  }

  /** A clinician has seen the alert and acted on it: it leaves the Today page. */
  async acknowledgeVitalAlert(
    clinicId: string,
    callerId: string,
    alertId: string,
    note: string | undefined,
  ) {
    const [row] = await this.db
      .update(vitalAlerts)
      .set({
        acknowledgedAt: new Date(),
        acknowledgedBy: callerId,
        acknowledgeNote: note || null,
      })
      .where(
        and(
          eq(vitalAlerts.id, alertId),
          eq(vitalAlerts.branchId, clinicId),
          isNull(vitalAlerts.acknowledgedAt),
          await this.assignedAlerts(clinicId, callerId),
        ),
      )
      .returning({
        id: vitalAlerts.id,
        patientId: vitalAlerts.patientId,
        familyMemberId: vitalAlerts.familyMemberId,
      });
    // Not theirs, or acknowledged by someone else meanwhile.
    if (!row) throw new NotFoundException('Alert not found');
    return row;
  }

  /**
   * A junior doctor only sees vitals for a patient assigned to them —
   * same gate as everywhere else in this file (see assertClinicHasTreated).
   * Owner is never scoped by it.
   */
  async getVitals(clinicId: string, callerId: string, appointmentId: string) {
    const appointment = await this.getAppointmentForVitals(
      clinicId,
      appointmentId,
    );
    await this.assertJuniorDoctorAssigned(
      clinicId,
      callerId,
      appointment.patientId,
      appointment.familyMemberId,
      () => new NotFoundException('Appointment not found at this clinic'),
    );
    // "Everything is attributed" (journeys.html) — a disputed reading has
    // a name on it, not just a user id. Left join + phone fallback, same
    // pattern as listStaff above.
    const [row] = await this.db
      .select({
        id: vitals.id,
        appointmentId: vitals.appointmentId,
        systolicMmhg: vitals.systolicMmhg,
        diastolicMmhg: vitals.diastolicMmhg,
        pulseBpm: vitals.pulseBpm,
        weightKg: vitals.weightKg,
        temperatureF: vitals.temperatureF,
        glucoseMgDl: vitals.glucoseMgDl,
        spo2Percent: vitals.spo2Percent,
        recordedBy: vitals.recordedBy,
        recordedByName: practitioners.fullName,
        recordedByEmail: authUsers.email,
        createdAt: vitals.createdAt,
        updatedAt: vitals.updatedAt,
      })
      .from(vitals)
      .leftJoin(practitioners, eq(practitioners.id, vitals.recordedBy))
      .leftJoin(authUsers, eq(authUsers.id, vitals.recordedBy))
      .where(eq(vitals.appointmentId, appointmentId))
      .limit(1);
    return row ?? null;
  }

  /**
   * Owner-only practice snapshot: visits/cancellations/no-shows per day,
   * unique patients, and per-practitioner visit share, over a fixed
   * trailing 30-day window (day boundaries are UTC, not clinic-local
   * Pakistan time — a real simplification, not worth a timezone-aware
   * bucketing pass yet). "Estimated revenue" is exactly that: the fees
   * quoted at booking (each visit type has its own), or for appointments
   * from before fees were recorded, the practice's current fee — not what
   * was actually collected: CareConnect doesn't process payments at all (see the product
   * doc's own open question on the platform's revenue model, which this
   * deliberately doesn't answer). Never present this as collected revenue.
   */
  async getAnalytics(clinicId: string) {
    const since = sql<Date>`date_trunc('day', now()) - interval '29 days'`;
    const dayExpr = sql<string>`date_trunc('day', ${appointments.scheduledStart})`;
    const visitStatuses = sql`(${appointments.status} in ('checked_in', 'completed'))`;

    const [daily, uniquePatientsRow, byPractitioner] = await Promise.all([
      this.db
        .select({
          day: dayExpr,
          visits: sql<number>`count(*) filter (where ${visitStatuses})::int`,
          cancelled: sql<number>`count(*) filter (where ${appointments.status} = 'cancelled')::int`,
          noShows: sql<number>`count(*) filter (where ${appointments.status} = 'no_show')::int`,
          // The fee quoted at booking; appointments from before 0038 have
          // none, so the practice's current fee stands in.
          estimatedRevenue: sql<string>`coalesce(sum(coalesce(${appointments.fee}, ${practitionerClinic.consultationFee})) filter (where ${visitStatuses}), 0)`,
        })
        .from(appointments)
        .innerJoin(
          practitionerClinic,
          and(
            eq(practitionerClinic.practitionerId, appointments.practitionerId),
            eq(practitionerClinic.clinicId, appointments.clinicId),
          ),
        )
        .where(
          and(
            eq(appointments.clinicId, clinicId),
            gte(appointments.scheduledStart, since),
          ),
        )
        .groupBy(dayExpr)
        .orderBy(dayExpr),

      this.db
        .select({
          count: sql<number>`count(distinct (${appointments.patientId}::text || ':' || coalesce(${appointments.familyMemberId}::text, '')))::int`,
        })
        .from(appointments)
        .where(
          and(
            eq(appointments.clinicId, clinicId),
            gte(appointments.scheduledStart, since),
            inArray(appointments.status, ['checked_in', 'completed']),
          ),
        ),

      this.db
        .select({
          practitionerId: appointments.practitionerId,
          practitionerFullName: practitioners.fullName,
          visits: sql<number>`count(*) filter (where ${visitStatuses})::int`,
        })
        .from(appointments)
        .innerJoin(
          practitioners,
          eq(practitioners.id, appointments.practitionerId),
        )
        .where(
          and(
            eq(appointments.clinicId, clinicId),
            gte(appointments.scheduledStart, since),
          ),
        )
        .groupBy(appointments.practitionerId, practitioners.fullName)
        .orderBy(desc(sql`count(*) filter (where ${visitStatuses})`)),
    ]);

    const totals = daily.reduce(
      (acc, d) => ({
        visits: acc.visits + d.visits,
        cancelled: acc.cancelled + d.cancelled,
        noShows: acc.noShows + d.noShows,
        estimatedRevenue: acc.estimatedRevenue + Number(d.estimatedRevenue),
      }),
      { visits: 0, cancelled: 0, noShows: 0, estimatedRevenue: 0 },
    );

    return {
      windowDays: 30,
      daily,
      totals: { ...totals, uniquePatients: uniquePatientsRow[0]?.count ?? 0 },
      byPractitioner,
    };
  }

  /**
   * The picker for attachRecord below — recent visits at this clinic, so
   * staff select "the pending order," not a free-text patient name (see
   * journeys.html, "a lab report came in... matched by the pending echo
   * order, not the name... two similar names, confirm before saving").
   * Same 30-day window as getAnalytics, for no reason other than
   * consistency — a report almost always follows a recent visit. Scoped
   * to assigned patients for a junior doctor caller, same as everywhere
   * else (see assertJuniorDoctorAssigned).
   */
  async listAppointmentsForAttach(clinicId: string, callerId: string) {
    const since = sql<Date>`date_trunc('day', now()) - interval '30 days'`;
    const assignedOnly = await this.assignedOnly(
      clinicId,
      callerId,
      appointments,
    );
    return this.db
      .select({
        appointmentId: appointments.id,
        scheduledStart: appointments.scheduledStart,
        patientFullName: patients.fullName,
        familyMemberFullName: familyMembers.fullName,
      })
      .from(appointments)
      .innerJoin(patients, eq(patients.id, appointments.patientId))
      .leftJoin(
        familyMembers,
        eq(familyMembers.id, appointments.familyMemberId),
      )
      .where(
        and(
          eq(appointments.clinicId, clinicId),
          gte(appointments.scheduledStart, since),
          inArray(appointments.status, ['checked_in', 'completed']),
          assignedOnly,
        ),
      )
      .orderBy(desc(appointments.scheduledStart));
  }

  /** Verifies the appointment is this clinic's, then applies the same assignment scoping as everywhere else, before handing off to VaultService — the actual attribution/storage logic lives there, shared with nothing else here. */
  async attachRecord(
    clinicId: string,
    attachedBy: string,
    appointmentId: string,
    recordType: RecordType,
    file: UploadedFile,
  ) {
    const [appointment] = await this.db
      .select({
        clinicId: appointments.clinicId,
        patientId: appointments.patientId,
        familyMemberId: appointments.familyMemberId,
      })
      .from(appointments)
      .where(eq(appointments.id, appointmentId))
      .limit(1);
    if (!appointment || appointment.clinicId !== clinicId) {
      throw new NotFoundException('Appointment not found at this clinic');
    }
    await this.assertJuniorDoctorAssigned(
      clinicId,
      attachedBy,
      appointment.patientId,
      appointment.familyMemberId,
      () => new NotFoundException('Appointment not found at this clinic'),
    );
    return this.vaultService.attachRecord(
      appointmentId,
      attachedBy,
      recordType,
      file,
    );
  }
}

/**
 * The patients list's search box: name, MRN, phone, email or CNIC / B-Form.
 * Numbers match on their digits (so 0300 1234567, +92300... and 92300...
 * all work), from 4 digits up so a short number doesn't match everyone.
 */
export function matchesPatientSearch(
  row: {
    fullName: string;
    guardianFullName: string;
    mrn: string;
    nationalId: string | null;
    phone: string | null;
    email: string | null;
  },
  query: string | undefined,
): boolean {
  const q = query?.trim().toLowerCase();
  if (!q) return true;
  if (
    row.fullName.toLowerCase().includes(q) ||
    row.guardianFullName.toLowerCase().includes(q) ||
    row.mrn.toLowerCase().includes(q)
  ) {
    return true;
  }
  if (q.includes('@') || q.length >= 3) {
    if ((row.email ?? '').toLowerCase().includes(q)) return true;
  }
  let digits = q.replace(/\D/g, '');
  if (digits.length < 4) return false;
  if (digits.startsWith('0')) digits = digits.slice(1); // 0300... -> 300...
  return [row.mrn, row.nationalId, row.phone].some((value) =>
    (value ?? '').replace(/\D/g, '').includes(digits),
  );
}
