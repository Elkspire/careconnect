import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { and, eq, gte, inArray, min, sum } from 'drizzle-orm';
import {
  type PatientAcuity,
  staffPermissions,
} from '@careconnect/shared-types';
import {
  type DashboardWidgetSetting,
  dashboardWidgets,
} from '@careconnect/validation';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  clinicStaff,
  invoicePayments,
  invoiceRefunds,
  invoices,
  practicePatientBranches,
  practicePatients,
  staffDashboards,
} from '../../common/database/schema';
import { clinicDateTime, toClinicDateString } from '../booking/availability';
import { ClinicService } from './clinic.service';
import { PatientCareService } from './patient-care.service';
import { PatientMergeService } from './patient-merge.service';

export interface DashboardPatients {
  /** Everyone on the caller's patient list who hasn't been discharged. */
  active: number;
  /** Of those, first seen or registered at this branch this month. */
  newThisMonth: number;
  /** How closely the active ones are watched; `none`: nobody has said. */
  risk: Record<PatientAcuity | 'none', number>;
}

const keyOf = (s: { patientId: string; familyMemberId: string | null }) =>
  `${s.patientId}:${s.familyMemberId ?? ''}`;

/** The clinic dashboard: the caller's own widgets, and the numbers no other route has. */
@Injectable()
export class DashboardService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly clinicService: ClinicService,
    private readonly patientMerges: PatientMergeService,
    private readonly patientCare: PatientCareService,
  ) {}

  /**
   * `patients` and `collected` are null when no visible widget needs them;
   * `collected` also when the caller doesn't take payments.
   */
  async get(clinicId: string, callerId: string) {
    const [staff] = await this.db
      .select({
        role: clinicStaff.role,
        revokedPermissions: clinicStaff.revokedPermissions,
      })
      .from(clinicStaff)
      .where(
        and(
          eq(clinicStaff.clinicId, clinicId),
          eq(clinicStaff.userId, callerId),
          eq(clinicStaff.status, 'active'),
        ),
      )
      .limit(1);
    if (!staff) throw new ForbiddenException();

    const widgets = await this.widgetsOf(callerId);
    const shows = (widget: DashboardWidgetSetting['widget']) =>
      widgets.some((w) => w.widget === widget && w.visible);
    const [patients, collected] = await Promise.all([
      shows('kpis') || shows('risk') ? this.patients(clinicId, callerId) : null,
      shows('kpis') &&
      staffPermissions(staff.role, staff.revokedPermissions).includes(
        'billingPayments',
      )
        ? this.collected(clinicId, staff.role === 'owner')
        : null,
    ]);
    return { widgets, patients, collected };
  }

  async save(
    callerId: string,
    widgets: DashboardWidgetSetting[],
  ): Promise<{ widgets: DashboardWidgetSetting[] }> {
    await this.db
      .insert(staffDashboards)
      .values({ userId: callerId, widgets })
      .onConflictDoUpdate({
        target: staffDashboards.userId,
        set: { widgets, updatedAt: new Date() },
      });
    return { widgets: dashboardWidgets(widgets) };
  }

  private async widgetsOf(userId: string): Promise<DashboardWidgetSetting[]> {
    const [row] = await this.db
      .select({ widgets: staffDashboards.widgets })
      .from(staffDashboards)
      .where(eq(staffDashboards.userId, userId))
      .limit(1);
    return dashboardWidgets(row?.widgets);
  }

  /** Counted from who is on the patient list (not the list itself), so the numbers match it (a junior doctor's assigned ones, merged records once). */
  private async patients(
    clinicId: string,
    callerId: string,
  ): Promise<DashboardPatients> {
    const [people, firstSeen] = await Promise.all([
      this.clinicService.listSubjects(clinicId, callerId),
      this.firstSeen(clinicId),
    ]);
    const care = await this.patientCare.careFor(clinicId, people);
    const monthStart = this.monthStart();
    const result: DashboardPatients = {
      active: 0,
      newThisMonth: 0,
      risk: { high: 0, medium: 0, low: 0, none: 0 },
    };
    for (const person of people) {
      const { status, acuity } = care.get(keyOf(person))!;
      if (status === 'discharged') continue;
      result.active++;
      result.risk[acuity ?? 'none']++;
      const since = firstSeen.get(keyOf(person));
      if (since && since >= monthStart) result.newThisMonth++;
    }
    return result;
  }

  /** When each person first came to this branch, or was registered at it. */
  private async firstSeen(clinicId: string): Promise<Map<string, Date>> {
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    const [{ shownAs }, visits, registered] = await Promise.all([
      this.patientMerges.resolver(organisationId),
      this.db
        .select({
          patientId: appointments.patientId,
          familyMemberId: appointments.familyMemberId,
          at: min(appointments.scheduledStart),
        })
        .from(appointments)
        .where(
          and(
            eq(appointments.clinicId, clinicId),
            inArray(appointments.status, ['checked_in', 'completed']),
          ),
        )
        .groupBy(appointments.patientId, appointments.familyMemberId),
      this.db
        .select({
          patientId: practicePatients.patientId,
          familyMemberId: practicePatients.familyMemberId,
          at: practicePatientBranches.addedAt,
        })
        .from(practicePatientBranches)
        .innerJoin(
          practicePatients,
          eq(practicePatients.id, practicePatientBranches.practicePatientId),
        )
        .where(eq(practicePatientBranches.clinicId, clinicId)),
    ]);
    const first = new Map<string, Date>();
    for (const row of [...visits, ...registered]) {
      if (!row.at) continue;
      const key = shownAs(keyOf(row));
      const current = first.get(key);
      if (!current || row.at < current) first.set(key, row.at);
    }
    return first;
  }

  /** Taken from patients at this branch, less refunds. The month's total is the owner's, like Analytics. */
  private async collected(clinicId: string, withMonth: boolean) {
    const dayStart = clinicDateTime(toClinicDateString(new Date()), '00:00');
    const [today, month] = await Promise.all([
      this.takenSince(clinicId, dayStart),
      withMonth ? this.takenSince(clinicId, this.monthStart()) : null,
    ]);
    return { today, month };
  }

  private async takenSince(clinicId: string, since: Date): Promise<number> {
    const [[paid], [refunded]] = await Promise.all([
      this.db
        .select({ total: sum(invoicePayments.amount) })
        .from(invoicePayments)
        .innerJoin(invoices, eq(invoices.id, invoicePayments.invoiceId))
        .where(
          and(
            eq(invoices.clinicId, clinicId),
            gte(invoicePayments.receivedAt, since),
          ),
        ),
      this.db
        .select({ total: sum(invoiceRefunds.amount) })
        .from(invoiceRefunds)
        .innerJoin(invoices, eq(invoices.id, invoiceRefunds.invoiceId))
        .where(
          and(
            eq(invoices.clinicId, clinicId),
            gte(invoiceRefunds.refundedAt, since),
          ),
        ),
    ]);
    return Number(paid?.total ?? 0) - Number(refunded?.total ?? 0);
  }

  private monthStart(): Date {
    const today = toClinicDateString(new Date());
    return clinicDateTime(`${today.slice(0, 7)}-01`, '00:00');
  }
}
