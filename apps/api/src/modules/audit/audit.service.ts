import { Inject, Injectable } from '@nestjs/common';
import {
  type AuditAction,
  type AuditCategory,
  REFUND_AUDIT_RESOURCES,
  SECURITY_AUDIT_RESOURCES,
} from '@careconnect/shared-types';
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  lt,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  appointments,
  auditLog,
  authUsers,
  clinicStaff,
  familyMembers,
  patientRecords,
  patients,
  practitioners,
} from '../../common/database/schema';
import type { RequestOrigin } from '../../common/util/request-origin';

export interface AuditEntry extends RequestOrigin {
  /** Null for something nobody did (an automatic refund after a request expired). */
  actorUserId: string | null;
  actorRole: string;
  action: AuditAction;
  resourceType: string;
  resourceId?: string;
  clinicId?: string;
  patientId?: string;
  /** Where to find the patient, for a route that only names one of these. */
  patientOf?: { appointmentId: string } | { recordId: string };
  metadata?: Record<string, unknown>;
}

export interface AuditTrailFilters {
  category?: AuditCategory;
  actorUserId?: string;
  /** Inclusive, ISO dates or timestamps. */
  from?: string;
  to?: string;
  /** Cursor: entries strictly older than this entry. */
  before?: string;
}

export const AUDIT_PAGE_SIZE = 50;

/** 39.40.12.7 -> 39.40.x.x, as on the plan's screen; IPv6 keeps its first two groups. */
export function maskIp(ip: string | null): string | null {
  if (!ip) return null;
  const v4 = ip.replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) {
    return v4.split('.').slice(0, 2).join('.') + '.x.x';
  }
  return ip.split(':').slice(0, 2).join(':') + ':…';
}

@Injectable()
export class AuditLogService {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /** `db`: a transaction, so the entry stands or falls with what it records. */
  async record(
    entry: AuditEntry,
    db: Pick<Database, 'insert'> = this.db,
  ): Promise<void> {
    await this.recordMany([entry], db);
  }

  /** Whether this person's same change to the same thing is on record from the last few minutes. */
  async recordedWithin(entry: AuditEntry, minutes: number): Promise<boolean> {
    if (!entry.resourceId || !entry.actorUserId) return false;
    const [row] = await this.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.actorUserId, entry.actorUserId),
          eq(auditLog.action, entry.action),
          eq(auditLog.resourceType, entry.resourceType),
          eq(auditLog.resourceId, entry.resourceId),
          gte(auditLog.createdAt, new Date(Date.now() - minutes * 60_000)),
        ),
      )
      .limit(1);
    return !!row;
  }

  /** Several entries in one insert: one event seen from each of a user's branches. */
  async recordMany(
    entries: AuditEntry[],
    db: Pick<Database, 'insert'> = this.db,
  ): Promise<void> {
    if (entries.length === 0) return;
    await db.insert(auditLog).values(
      entries.map((entry) => ({
        actorUserId: entry.actorUserId,
        actorRole: entry.actorRole,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId,
        clinicId: entry.clinicId,
        patientId: entry.patientId ?? this.patientOf(entry.patientOf),
        metadata: entry.metadata ?? {},
        ipAddress: entry.ipAddress,
        userAgent: entry.userAgent,
      })),
    );
  }

  private patientOf(target: AuditEntry['patientOf']): SQL | undefined {
    if (!target) {
      return undefined;
    }
    return 'recordId' in target
      ? sql`(select ${patientRecords.patientId} from ${patientRecords} where ${patientRecords.id} = ${target.recordId})`
      : sql`(select ${appointments.patientId} from ${appointments} where ${appointments.id} = ${target.appointmentId})`;
  }

  /** Owner-facing read endpoint per the Phase 1 plan's AuditModule notes. */
  listForActor(actorUserId: string) {
    return this.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.actorUserId, actorUserId))
      .orderBy(desc(auditLog.createdAt))
      .limit(200);
  }

  /**
   * The owner's audit trail for one branch, newest first, a page at a time.
   * Names are resolved now (a staff member's name at this branch, else
   * their practitioner or patient name, else their phone), so a removed
   * staff member still shows as who they were.
   */
  async listForBranch(clinicId: string, filters: AuditTrailFilters) {
    const security = [...SECURITY_AUDIT_RESOURCES];
    const conditions: (SQL | undefined)[] = [eq(auditLog.clinicId, clinicId)];
    switch (filters.category) {
      case 'views':
        conditions.push(eq(auditLog.action, 'view'));
        break;
      case 'edits':
        conditions.push(
          inArray(auditLog.action, ['create', 'update', 'delete']),
          // A refused refund changed nothing.
          notInArray(auditLog.resourceType, [...security, 'refund_refused']),
        );
        break;
      case 'exports':
        conditions.push(eq(auditLog.action, 'export'));
        break;
      case 'security':
        conditions.push(inArray(auditLog.resourceType, security));
        break;
      case 'refunds':
        conditions.push(
          inArray(auditLog.resourceType, [...REFUND_AUDIT_RESOURCES]),
        );
        break;
    }
    if (filters.actorUserId) {
      conditions.push(eq(auditLog.actorUserId, filters.actorUserId));
    }
    // A bare date means the whole day, in Pakistan time. (new Date() alone
    // would read it as UTC midnight, 5am in Pakistan, and skip the night.)
    if (filters.from) {
      const from = /^\d{4}-\d{2}-\d{2}$/.test(filters.from)
        ? new Date(`${filters.from}T00:00:00.000+05:00`)
        : new Date(filters.from);
      conditions.push(gte(auditLog.createdAt, from));
    }
    if (filters.to) {
      const to = /^\d{4}-\d{2}-\d{2}$/.test(filters.to)
        ? new Date(`${filters.to}T23:59:59.999+05:00`)
        : new Date(filters.to);
      conditions.push(lt(auditLog.createdAt, to));
    }
    if (filters.before) {
      const cursor = this.db
        .select({ createdAt: auditLog.createdAt })
        .from(auditLog)
        .where(eq(auditLog.id, filters.before));
      conditions.push(
        or(
          lt(auditLog.createdAt, sql`(${cursor})`),
          and(
            eq(auditLog.createdAt, sql`(${cursor})`),
            lt(auditLog.id, filters.before),
          ),
        ),
      );
    }

    const rows = await this.db
      .select({
        id: auditLog.id,
        createdAt: auditLog.createdAt,
        actorUserId: auditLog.actorUserId,
        actorRole: auditLog.actorRole,
        actorName: sql<
          string | null
        >`coalesce(${clinicStaff.fullName}, ${practitioners.fullName}, ${authUsers.email})`,
        action: auditLog.action,
        resourceType: auditLog.resourceType,
        patientId: auditLog.patientId,
        patientName: sql<
          string | null
        >`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
        metadata: auditLog.metadata,
        ipAddress: auditLog.ipAddress,
        userAgent: auditLog.userAgent,
      })
      .from(auditLog)
      .leftJoin(
        clinicStaff,
        and(
          eq(clinicStaff.userId, auditLog.actorUserId),
          eq(clinicStaff.clinicId, clinicId),
        ),
      )
      .leftJoin(practitioners, eq(practitioners.id, auditLog.actorUserId))
      .leftJoin(authUsers, eq(authUsers.id, auditLog.actorUserId))
      .leftJoin(patients, eq(patients.id, auditLog.patientId))
      .leftJoin(
        familyMembers,
        eq(
          familyMembers.id,
          sql`nullif(${auditLog.metadata}->>'familyMemberId', '')::uuid`,
        ),
      )
      .where(and(...conditions))
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(AUDIT_PAGE_SIZE + 1);

    const entries = rows
      .slice(0, AUDIT_PAGE_SIZE)
      .map(({ ipAddress, ...row }) => ({
        ...row,
        ip: maskIp(ipAddress),
      }));
    return {
      entries,
      nextBefore:
        rows.length > AUDIT_PAGE_SIZE ? entries[entries.length - 1]!.id : null,
    };
  }
}
