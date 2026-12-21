import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  labFlag,
  labReportStatus,
  type SaveLabReportInput,
} from '@careconnect/validation';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  authUsers,
  clinics,
  clinicStaff,
  familyMembers,
  labReports,
  labResults,
  organisations,
  patients,
  practicePatientMerges,
  practitioners,
} from '../../common/database/schema';
import { NotificationDispatcher } from '../notifications/notification-dispatcher.service';
import { toNotificationLocale } from '../notifications/templates';

/** A patient, or one of their family members. */
export interface LabSubject {
  patientId: string;
  familyMemberId: string | null;
}

export const EVENT_LAB_REPORT_READY = 'lab.report_ready';

const isSubject = (s: LabSubject) =>
  and(
    eq(labReports.patientId, s.patientId),
    s.familyMemberId
      ? eq(labReports.familyMemberId, s.familyMemberId)
      : isNull(labReports.familyMemberId),
  )!;

/** As with medicines: a report on a record a practice merged into this account's counts as theirs. */
const mergedIntoAccount = (patientId: string) =>
  and(
    eq(practicePatientMerges.organisationId, labReports.organisationId),
    eq(practicePatientMerges.mergedPatientId, labReports.patientId),
    sql`${practicePatientMerges.mergedFamilyMemberId} is not distinct from ${labReports.familyMemberId}`,
    isNull(practicePatientMerges.undoneAt),
    eq(practicePatientMerges.keptPatientId, patientId),
  );
const shownForMember = sql<
  string | null
>`case when ${practicePatientMerges.id} is null then ${labReports.familyMemberId} else ${practicePatientMerges.keptFamilyMemberId} end`;

const addedByName = sql<string | null>`coalesce(
  (select ${practitioners.fullName} from ${practitioners} where ${practitioners.id} = ${labReports.createdBy}),
  (select ${clinicStaff.fullName} from ${clinicStaff} where ${clinicStaff.userId} = ${labReports.createdBy} and ${clinicStaff.clinicId} = ${labReports.branchId} limit 1)
)`;

/**
 * Lab reports a clinic types in from the lab's printout. ClinicService checks
 * whose the staff may see; the patient side only reaches their own and their
 * family's.
 */
@Injectable()
export class LabReportsService {
  private readonly logger = new Logger(LabReportsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly notifications: NotificationDispatcher,
    private readonly config: ConfigService,
  ) {}

  /** A practice's reports for these people (a record and those merged into it), newest first. */
  async listFor(organisationId: string, subjects: LabSubject[]) {
    const rows = await this.db
      .select({
        id: labReports.id,
        testName: labReports.testName,
        labName: labReports.labName,
        reportedOn: labReports.reportedOn,
        note: labReports.note,
        addedByName,
        createdAt: labReports.createdAt,
      })
      .from(labReports)
      .where(
        and(
          eq(labReports.organisationId, organisationId),
          or(...subjects.map(isSubject)),
        ),
      )
      .orderBy(desc(labReports.reportedOn), desc(labReports.createdAt));
    return this.withResults(rows);
  }

  async add(
    organisationId: string,
    branchId: string,
    subject: LabSubject,
    userId: string,
    input: SaveLabReportInput,
  ) {
    const id = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(labReports)
        .values({
          organisationId,
          branchId,
          ...subject,
          ...reportFields(input),
          createdBy: userId,
        })
        .returning({ id: labReports.id });
      await tx.insert(labResults).values(resultRows(row!.id, input));
      return row!.id;
    });
    // The report is saved: a message that can't be sent doesn't undo it.
    await this.tellPatient(id, branchId, subject.patientId).catch(
      (err: Error) =>
        this.logger.error(`Lab report message: ${err.message}`, err.stack),
    );
    return { id };
  }

  /** Replaces the report and all its results. No new message: usually a typing mistake put right. */
  async update(
    organisationId: string,
    subjects: LabSubject[],
    reportId: string,
    input: SaveLabReportInput,
  ) {
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(labReports)
        .set({ ...reportFields(input), updatedAt: new Date() })
        .where(this.oneOf(organisationId, subjects, reportId))
        .returning({ id: labReports.id });
      if (!row) throw new NotFoundException('Lab report not found');
      await tx.delete(labResults).where(eq(labResults.reportId, reportId));
      await tx.insert(labResults).values(resultRows(reportId, input));
    });
    return { id: reportId };
  }

  async remove(
    organisationId: string,
    subjects: LabSubject[],
    reportId: string,
  ) {
    const [row] = await this.db
      .delete(labReports)
      .where(this.oneOf(organisationId, subjects, reportId))
      .returning({ id: labReports.id });
    if (!row) throw new NotFoundException('Lab report not found');
    return row;
  }

  async listMine(patientId: string) {
    const reports = await this.mine(patientId);
    return reports.map(({ results, note: _note, ...report }) => ({
      ...report,
      resultCount: results.length,
      outsideCount: results.filter((r) => r.flag && r.flag !== 'normal').length,
    }));
  }

  async getMine(patientId: string, reportId: string) {
    const [report] = await this.mine(patientId, eq(labReports.id, reportId));
    if (!report) throw new NotFoundException('Lab report not found');
    return report;
  }

  private async mine(patientId: string, where?: SQL) {
    const rows = await this.db
      .select({
        id: labReports.id,
        familyMemberId: shownForMember,
        forName: sql<string>`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
        practiceName: organisations.name,
        testName: labReports.testName,
        labName: labReports.labName,
        reportedOn: labReports.reportedOn,
        note: labReports.note,
        addedByName,
      })
      .from(labReports)
      .leftJoin(practicePatientMerges, mergedIntoAccount(patientId))
      .innerJoin(patients, eq(patients.id, patientId))
      .innerJoin(organisations, eq(organisations.id, labReports.organisationId))
      .leftJoin(familyMembers, sql`${familyMembers.id} = ${shownForMember}`)
      .where(
        and(
          or(
            eq(labReports.patientId, patientId),
            isNotNull(practicePatientMerges.id),
          ),
          where,
        ),
      )
      .orderBy(desc(labReports.reportedOn), desc(labReports.createdAt));
    return this.withResults(rows);
  }

  private oneOf(
    organisationId: string,
    subjects: LabSubject[],
    reportId: string,
  ) {
    return and(
      eq(labReports.id, reportId),
      eq(labReports.organisationId, organisationId),
      or(...subjects.map(isSubject)),
    );
  }

  private async withResults<T extends { id: string }>(reports: T[]) {
    if (reports.length === 0) return [];
    const rows = await this.db
      .select()
      .from(labResults)
      .where(
        inArray(
          labResults.reportId,
          reports.map((r) => r.id),
        ),
      )
      .orderBy(asc(labResults.sortOrder));
    return reports.map((report) => {
      const results = rows
        .filter((r) => r.reportId === report.id)
        .map(({ reportId: _r, sortOrder: _s, ...r }) => ({
          ...r,
          flag: labFlag(r),
        }));
      return {
        ...report,
        status: labReportStatus(results.map((r) => r.flag)),
        results,
      };
    });
  }

  /** "Your report is ready", with no result in it. Only for those who can sign in to read it. */
  private async tellPatient(
    reportId: string,
    clinicId: string,
    patientId: string,
  ) {
    const [person] = await this.db
      .select({
        phone: patients.phone,
        email: sql<
          string | null
        >`coalesce(${patients.email}, ${authUsers.email})`,
        locale: patients.preferredLanguage,
        clinicName: clinics.name,
      })
      .from(patients)
      .innerJoin(authUsers, eq(authUsers.id, patients.id))
      .innerJoin(clinics, eq(clinics.id, clinicId))
      .where(eq(patients.id, patientId))
      .limit(1);
    if (!person) return;
    const locale = toNotificationLocale(person.locale);
    const origin = this.config.get<string>('WEB_ORIGIN');
    await this.notifications.dispatch({
      eventType: EVENT_LAB_REPORT_READY,
      templateKey: 'lab_report_ready',
      recipient: {
        userId: patientId,
        phone: person.phone ?? undefined,
        email: person.email ?? undefined,
      },
      payload: {
        clinicName: person.clinicName,
        url: origin ? `${origin}/${locale}/patient/labs/${reportId}` : '',
      },
      locale,
      clinicId,
    });
  }
}

const reportFields = (input: SaveLabReportInput) => ({
  testName: input.testName,
  labName: input.labName || null,
  reportedOn: input.reportedOn,
  note: input.note || null,
});

const resultRows = (reportId: string, input: SaveLabReportInput) =>
  input.results.map((r, sortOrder) => ({
    reportId,
    sortOrder,
    section: r.section || null,
    analyte: r.analyte ?? null,
    name: r.name,
    value: r.value,
    unit: r.unit || null,
    refLow: r.refLow ?? null,
    refHigh: r.refHigh ?? null,
    refText: r.refText || null,
    abnormal: r.abnormal ?? false,
  }));
