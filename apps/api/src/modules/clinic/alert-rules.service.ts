import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  type AlertRuleInput,
  alertRuleSchema,
  MAX_ALERT_RULES,
  type SaveAlertRuleInput,
} from '@careconnect/validation';
import {
  and,
  asc,
  count,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  max,
  min,
  or,
  sql,
} from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  alertRules,
  clinics,
  medicationDoses,
  medications,
  organisationSettings,
  vitalAlerts,
} from '../../common/database/schema';
import type { RedFlagSymptom } from '@careconnect/shared-types';
import type { Transaction } from '../booking/booking.service';
import { inBatches } from '../../common/util/in-batches';
import { toClinicDateString } from '../booking/availability';
import { countedFrom } from '../medications/medications.service';
import { missedSpell } from './alert-rules';
import { careKey } from './patient-care.service';
import { PatientMergeService, subjectFromKey } from './patient-merge.service';

const BATCH_SIZE = 10;

type AlertRuleRow = typeof alertRules.$inferSelect;

/** A saved rule as it was entered; the table keeps every kind's columns. */
const ruleOf = (row: AlertRuleRow): AlertRuleInput =>
  alertRuleSchema.parse({
    ...row,
    threshold: row.threshold === null ? undefined : Number(row.threshold),
  });

const columnsOf = (rule: AlertRuleInput) => ({
  kind: rule.kind,
  measure: rule.kind === 'reading' ? rule.measure : null,
  direction: rule.kind === 'reading' ? rule.direction : null,
  checks: rule.kind === 'reading' ? rule.checks : null,
  adultsOnly: rule.kind === 'reading' ? rule.adultsOnly : null,
  threshold: rule.kind === 'missed_doses' ? null : String(rule.threshold),
  days: rule.kind === 'reading' ? null : rule.days,
});

/**
 * The practice's own alert rules, kept by the owner and shared by all its
 * branches. Vitals are judged as they're saved (ClinicService.recordVitals);
 * missed doses once a day, from a cron.
 */
@Injectable()
export class AlertRulesService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly patientMerges: PatientMergeService,
  ) {}

  async list(clinicId: string) {
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    const [rows, outsideRange] = await Promise.all([
      this.db
        .select()
        .from(alertRules)
        .where(eq(alertRules.organisationId, organisationId))
        .orderBy(asc(alertRules.createdAt)),
      this.alertsOutsideRange(organisationId),
    ]);
    return {
      outsideRange,
      rules: rows.map((row) => ({
        id: row.id,
        enabled: row.enabled,
        rule: ruleOf(row),
      })),
    };
  }

  /** What a vitals check is judged by at this practice. */
  async forVitals(organisationId: string) {
    const [rows, outsideRange] = await Promise.all([
      this.db
        .select()
        .from(alertRules)
        .where(
          and(
            eq(alertRules.organisationId, organisationId),
            eq(alertRules.enabled, true),
            inArray(alertRules.kind, ['reading', 'weight_gain']),
          ),
        )
        .orderBy(asc(alertRules.createdAt)),
      this.alertsOutsideRange(organisationId),
    ]);
    return { outsideRange, rules: rows.map(ruleOf) };
  }

  private async alertsOutsideRange(organisationId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ on: organisationSettings.alertOutsideRange })
      .from(organisationSettings)
      .where(eq(organisationSettings.organisationId, organisationId))
      .limit(1);
    return row?.on ?? true;
  }

  async setOutsideRange(clinicId: string, userId: string, on: boolean) {
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    const values = {
      alertOutsideRange: on,
      updatedBy: userId,
      updatedAt: new Date(),
    };
    await this.db
      .insert(organisationSettings)
      .values({ organisationId, ...values })
      .onConflictDoUpdate({
        target: organisationSettings.organisationId,
        set: values,
      });
    return { outsideRange: on };
  }

  async add(clinicId: string, userId: string, input: SaveAlertRuleInput) {
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    const [existing] = await this.db
      .select({ rules: count() })
      .from(alertRules)
      .where(eq(alertRules.organisationId, organisationId));
    if (existing!.rules >= MAX_ALERT_RULES) {
      throw new ConflictException({
        code: 'too_many_rules',
        message: `A practice can have ${MAX_ALERT_RULES} alert rules`,
      });
    }
    const [row] = await this.db
      .insert(alertRules)
      .values({
        organisationId,
        ...columnsOf(input.rule),
        enabled: input.enabled,
        createdBy: userId,
      })
      .returning({ id: alertRules.id });
    return row!;
  }

  async update(clinicId: string, ruleId: string, input: SaveAlertRuleInput) {
    const [row] = await this.db
      .update(alertRules)
      .set({ ...columnsOf(input.rule), enabled: input.enabled })
      .where(await this.ownRule(clinicId, ruleId))
      .returning({ id: alertRules.id });
    if (!row) throw new NotFoundException('Alert rule not found');
    return row;
  }

  /** Alerts it already raised stay: they keep what the rule said. */
  async remove(clinicId: string, ruleId: string) {
    const [row] = await this.db
      .delete(alertRules)
      .where(await this.ownRule(clinicId, ruleId))
      .returning({ id: alertRules.id });
    if (!row) throw new NotFoundException('Alert rule not found');
    return row;
  }

  private async ownRule(clinicId: string, ruleId: string) {
    return and(
      eq(alertRules.id, ruleId),
      eq(
        alertRules.organisationId,
        await this.patientMerges.organisationOf(clinicId),
      ),
    );
  }

  /**
   * Whose record an alert about this visit goes on. Looked up before the
   * transaction that raises it: inside, it would wait for a second connection.
   */
  async recordFor(visit: {
    clinicId: string;
    patientId: string;
    familyMemberId: string | null;
  }) {
    const organisationId = await this.patientMerges.organisationOf(
      visit.clinicId,
    );
    const { shownAs } = await this.patientMerges.resolver(organisationId);
    return {
      organisationId,
      branchId: visit.clinicId,
      ...subjectFromKey(shownAs(careKey(visit))),
    };
  }

  /**
   * An alert for the red flags on a pre-visit form. True if it's news: the
   * first, or one with a symptom it didn't have, which opens it again. Never
   * taken back when the patient changes the form; a clinician closes it.
   */
  async raiseRedFlags(
    tx: Transaction,
    appointmentId: string,
    record: Awaited<ReturnType<AlertRulesService['recordFor']>>,
    flags: RedFlagSymptom[],
  ): Promise<boolean> {
    const [existing] = await tx
      .select({ ruleHits: vitalAlerts.ruleHits })
      .from(vitalAlerts)
      .where(eq(vitalAlerts.preVisitAppointmentId, appointmentId))
      .limit(1);
    const known = (existing?.ruleHits ?? []).flatMap((hit) =>
      hit.kind === 'red_flag' ? [hit.symptom] : [],
    );
    const added = flags.filter((flag) => !known.includes(flag));
    if (added.length === 0) return false;

    const ruleHits = [...known, ...added].map((symptom) => ({
      kind: 'red_flag' as const,
      symptom,
    }));
    await tx
      .insert(vitalAlerts)
      .values({
        ...record,
        preVisitAppointmentId: appointmentId,
        readings: [],
        ruleHits,
      })
      .onConflictDoUpdate({
        target: vitalAlerts.preVisitAppointmentId,
        set: {
          ruleHits,
          raisedAt: new Date(),
          acknowledgedAt: null,
          acknowledgedBy: null,
          acknowledgeNote: null,
        },
      });
    return true;
  }

  /**
   * Alerts for medicines not checked off for as many due days as the
   * practice's rule says: one for each spell, its length kept up to date
   * until someone acknowledges it. Returns how many are new.
   */
  async raiseMissedDoses(): Promise<number> {
    const today = toClinicDateString(new Date());
    const practices = await this.db
      .select({
        organisationId: alertRules.organisationId,
        days: sql<number>`min(${alertRules.days})`.mapWith(Number),
      })
      .from(alertRules)
      .where(
        and(eq(alertRules.kind, 'missed_doses'), eq(alertRules.enabled, true)),
      )
      .groupBy(alertRules.organisationId);

    let raised = 0;
    for (const { organisationId, days } of practices) {
      raised += await this.raiseMissedDosesAt(organisationId, days, today);
    }
    return raised;
  }

  private async raiseMissedDosesAt(
    organisationId: string,
    days: number,
    today: string,
  ): Promise<number> {
    const current = await this.db
      .select({
        id: medications.id,
        // The branch that listed it, or any other if that one is gone.
        branchId: sql<
          string | null
        >`coalesce(${medications.branchId}, (select ${clinics.id} from ${clinics} where ${clinics.organisationId} = ${medications.organisationId} order by ${clinics.id} limit 1))`,
        patientId: medications.patientId,
        familyMemberId: medications.familyMemberId,
        drugName: medications.drugName,
        frequency: medications.frequency,
        timesPerDay: medications.timesPerDay,
        days: medications.days,
        startDate: medications.startDate,
        endDate: medications.endDate,
        confirmedAt: medications.confirmedAt,
        lastTakenOn: max(medicationDoses.dueOn),
      })
      .from(medications)
      .leftJoin(
        medicationDoses,
        eq(medicationDoses.medicationId, medications.id),
      )
      .where(
        and(
          eq(medications.organisationId, organisationId),
          isNull(medications.stoppedAt),
          // The patient can't see one a doctor hasn't confirmed.
          eq(medications.awaitingConfirmation, false),
          lte(medications.startDate, today),
          or(isNull(medications.endDate), gte(medications.endDate, today)),
        ),
      )
      .groupBy(medications.id);
    if (current.length === 0) return 0;

    // Only people who check doses off: for anyone else there's nothing to miss.
    const firsts = await this.db
      .select({
        patientId: medications.patientId,
        familyMemberId: medications.familyMemberId,
        first: min(medicationDoses.dueOn),
      })
      .from(medicationDoses)
      .innerJoin(medications, eq(medications.id, medicationDoses.medicationId))
      .where(eq(medications.organisationId, organisationId))
      .groupBy(medications.patientId, medications.familyMemberId);
    const firstBy = new Map(firsts.map((f) => [careKey(f), f.first]));
    const { shownAs } = await this.patientMerges.resolver(organisationId);

    const spells = current.flatMap((m) => {
      const spell = missedSpell(
        { ...m, startDate: countedFrom(m), stoppedOn: null },
        m.lastTakenOn,
        firstBy.get(careKey(m)) ?? null,
        today,
        days,
      );
      return spell && m.branchId ? [{ ...m, branchId: m.branchId, spell }] : [];
    });
    let raised = 0;
    await inBatches(spells, BATCH_SIZE, async (m) => {
      const ruleHits = [
        {
          kind: 'missed_doses' as const,
          drugName: m.drugName,
          ...m.spell,
        },
      ];
      const [row] = await this.db
        .insert(vitalAlerts)
        .values({
          organisationId,
          branchId: m.branchId,
          medicationId: m.id,
          missedSince: m.spell.since,
          ...subjectFromKey(shownAs(careKey(m))),
          readings: [],
          ruleHits,
        })
        .onConflictDoUpdate({
          target: [vitalAlerts.medicationId, vitalAlerts.missedSince],
          set: { ruleHits },
          setWhere: isNull(vitalAlerts.acknowledgedAt),
        })
        .returning({ isNew: sql<boolean>`xmax = 0` });
      if (row?.isNew) raised += 1;
    });
    return raised;
  }
}
