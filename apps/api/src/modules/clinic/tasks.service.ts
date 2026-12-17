import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  type ClinicStaffRole,
  staffPermissions,
} from '@careconnect/shared-types';
import type {
  CreateTaskInput,
  TaskRefusal,
  TaskScope,
  UpdateTaskInput,
} from '@careconnect/validation';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  isNull,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  authUsers,
  clinicStaff,
  familyMembers,
  patientAssignments,
  patients,
  practitioners,
  tasks,
} from '../../common/database/schema';
import { staffNameAt } from '../../common/database/staff-name';
import { DAY_MS, toClinicDateString } from '../booking/availability';
import {
  EVENT_TASK_ASSIGNED,
  TaskAssignedEvent,
} from '../notifications/events';
import { ClinicService } from './clinic.service';
import { careKey, type Subject } from './patient-care.service';
import { PatientMergeService } from './patient-merge.service';

/** Done tasks stay on the lists this long. */
const DONE_DAYS = 30;
const MAX_TASKS = 500;

/** Why whoever has an open task can't do it: the giver or owner has to pass it on. */
export type AssigneeIssue = 'left' | 'cannot_see_patient';

export interface StaffMember {
  userId: string;
  role: ClinicStaffRole;
  fullName: string | null;
}

/** What decides who sees a task, and whether its assignee still can. */
interface Branch {
  staff: Map<string, StaffMember>;
  isOwner: boolean;
  canSee: (userId: string, subject: Subject | null) => boolean;
}

const refuse = (code: TaskRefusal, message: string) =>
  new BadRequestException({ statusCode: 400, code, message });

const subjectOf = (row: {
  patientId: string | null;
  familyMemberId: string | null;
}): Subject | null =>
  row.patientId
    ? { patientId: row.patientId, familyMemberId: row.familyMemberId }
    : null;

/**
 * Tasks between a branch's staff. Seen by whoever has to do it, whoever gave
 * it and the owner, plus on the patient's record by those who can read it.
 * A junior doctor never sees one about a patient they aren't assigned.
 */
@Injectable()
export class TasksService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly clinicService: ClinicService,
    private readonly patientMerges: PatientMergeService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /** Open tasks, soonest first, then those done in the last 30 days. */
  async list(clinicId: string, callerId: string, scope: TaskScope) {
    const branch = await this.branch(clinicId, callerId);
    if (scope === 'all' && !branch.isOwner) {
      throw new ForbiddenException("Only the owner sees everyone's tasks");
    }
    const whose = {
      mine: eq(tasks.assignedTo, callerId),
      given: and(
        eq(tasks.createdBy, callerId),
        or(isNull(tasks.assignedTo), ne(tasks.assignedTo, callerId)),
      ),
      all: undefined,
    }[scope];
    return this.read(clinicId, callerId, branch, whose);
  }

  /** Everyone's tasks about one patient, with those of records merged into theirs. */
  async listForPatient(clinicId: string, callerId: string, subject: Subject) {
    await this.clinicService.assertClinicHasTreated(
      clinicId,
      callerId,
      subject.patientId,
      subject.familyMemberId ?? undefined,
    );
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    const [branch, { mergedHere }] = await Promise.all([
      this.branch(clinicId, callerId),
      this.patientMerges.resolver(organisationId),
    ]);
    const subjects = [
      subject,
      ...(mergedHere.get(careKey(subject)) ?? []).map((m) => m.merged),
    ];
    return this.read(
      clinicId,
      callerId,
      branch,
      or(
        ...subjects.map((s) =>
          and(
            eq(tasks.patientId, s.patientId),
            s.familyMemberId
              ? eq(tasks.familyMemberId, s.familyMemberId)
              : isNull(tasks.familyMemberId),
          ),
        ),
      ),
    );
  }

  /** Who a task can be given to: the branch's active staff. */
  async assignees(clinicId: string, callerId: string): Promise<StaffMember[]> {
    const { staff } = await this.branch(clinicId, callerId);
    return [...staff.values()].sort((a, b) =>
      (a.fullName ?? '').localeCompare(b.fullName ?? ''),
    );
  }

  async create(clinicId: string, callerId: string, input: CreateTaskInput) {
    const branch = await this.branch(clinicId, callerId);
    let subject: Subject | null = null;
    if (input.patient) {
      // Billing staff have no patient list to choose from.
      const caller = await this.permissionsOf(clinicId, callerId);
      if (
        !caller.includes('viewRecords') &&
        !caller.includes('manageSchedule')
      ) {
        throw new ForbiddenException('You cannot look up patients here');
      }
      const { patientId, familyMemberId } = input.patient;
      await this.clinicService.assertClinicHasTreated(
        clinicId,
        callerId,
        patientId,
        familyMemberId ?? undefined,
      );
      subject = { patientId, familyMemberId };
    }
    this.assertAssignable(branch, input.assignedTo, subject);
    this.assertNotPast(input.dueOn);

    const [row] = await this.db
      .insert(tasks)
      .values({
        branchId: clinicId,
        title: input.title,
        details: input.details,
        priority: input.priority,
        dueOn: input.dueOn,
        assignedTo: input.assignedTo,
        patientId: subject?.patientId ?? null,
        familyMemberId: subject?.familyMemberId ?? null,
        createdBy: callerId,
      })
      .returning();
    await this.tellAssignee(clinicId, callerId, row!);
    return this.saved(row!);
  }

  /** Changed by whoever gave it, or the owner, while it's open. */
  async update(
    clinicId: string,
    callerId: string,
    taskId: string,
    input: UpdateTaskInput,
  ) {
    const { task, branch } = await this.find(clinicId, callerId, taskId);
    this.assertCanEdit(task, callerId, branch);
    if (input.assignedTo !== task.assignedTo) {
      this.assertAssignable(branch, input.assignedTo, subjectOf(task));
    }
    if (input.dueOn !== task.dueOn) this.assertNotPast(input.dueOn);

    const [row] = await this.db
      .update(tasks)
      .set({
        title: input.title,
        details: input.details,
        priority: input.priority,
        dueOn: input.dueOn,
        assignedTo: input.assignedTo,
        updatedAt: new Date(),
      })
      .where(and(eq(tasks.id, taskId), isNull(tasks.doneAt)))
      .returning();
    // Done or deleted meanwhile.
    if (!row) throw new NotFoundException('Task not found');
    if (row.assignedTo !== task.assignedTo) {
      await this.tellAssignee(clinicId, callerId, row);
    }
    return this.saved(row);
  }

  /** Ticked off, or reopened, by whoever has it, whoever gave it or the owner. */
  async setDone(
    clinicId: string,
    callerId: string,
    taskId: string,
    done: boolean,
  ) {
    const { task } = await this.find(clinicId, callerId, taskId);
    // Already so: keep who did it, and when.
    if (done === !!task.doneAt) return this.saved(task);
    const [row] = await this.db
      .update(tasks)
      .set({
        doneAt: done ? new Date() : null,
        doneBy: done ? callerId : null,
        updatedAt: new Date(),
      })
      .where(eq(tasks.id, taskId))
      .returning();
    if (!row) throw new NotFoundException('Task not found');
    return this.saved(row);
  }

  async remove(clinicId: string, callerId: string, taskId: string) {
    const { task, branch } = await this.find(clinicId, callerId, taskId);
    this.assertCanEdit(task, callerId, branch);
    await this.db.delete(tasks).where(eq(tasks.id, taskId));
    return this.saved(task);
  }

  /** What the audit trail needs: which task, and who it's about. */
  private saved(row: typeof tasks.$inferSelect) {
    return {
      id: row.id,
      patientId: row.patientId,
      familyMemberId: row.familyMemberId,
    };
  }

  private assertCanEdit(
    task: typeof tasks.$inferSelect,
    callerId: string,
    branch: Branch,
  ) {
    if (task.createdBy !== callerId && !branch.isOwner) {
      throw new ForbiddenException('Only whoever gave this task can change it');
    }
  }

  private assertAssignable(
    branch: Branch,
    userId: string,
    subject: Subject | null,
  ) {
    if (!branch.staff.has(userId)) {
      throw refuse('assignee_gone', 'They do not work at this branch');
    }
    if (!branch.canSee(userId, subject)) {
      throw refuse(
        'assignee_not_assigned',
        'This junior doctor is not assigned that patient',
      );
    }
  }

  private assertNotPast(dueOn: string) {
    if (dueOn < toClinicDateString(new Date())) {
      throw refuse('due_in_past', 'The due date has passed');
    }
  }

  /** The task, if it's the caller's to see here. */
  private async find(clinicId: string, callerId: string, taskId: string) {
    const [[task], branch] = await Promise.all([
      this.db
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.branchId, clinicId)))
        .limit(1),
      this.branch(clinicId, callerId),
    ]);
    if (
      !task ||
      !(
        branch.isOwner ||
        task.assignedTo === callerId ||
        task.createdBy === callerId
      ) ||
      !branch.canSee(callerId, subjectOf(task))
    ) {
      throw new NotFoundException('Task not found');
    }
    return { task, branch };
  }

  private async read(
    clinicId: string,
    callerId: string,
    branch: Branch,
    which: SQL | undefined,
  ) {
    const rows = await this.db
      .select({
        id: tasks.id,
        title: tasks.title,
        details: tasks.details,
        priority: tasks.priority,
        dueOn: tasks.dueOn,
        patientId: tasks.patientId,
        familyMemberId: tasks.familyMemberId,
        patientName: sql<
          string | null
        >`coalesce(${familyMembers.fullName}, ${patients.fullName})`,
        patientMrn: sql<
          string | null
        >`coalesce(${familyMembers.mrn}, ${patients.mrn})`,
        assignedTo: tasks.assignedTo,
        assigneeName: staffNameAt(clinicId, tasks.assignedTo),
        createdBy: tasks.createdBy,
        createdByName: staffNameAt(clinicId, tasks.createdBy),
        doneAt: tasks.doneAt,
        doneByName: staffNameAt(clinicId, tasks.doneBy),
      })
      .from(tasks)
      .leftJoin(patients, eq(patients.id, tasks.patientId))
      .leftJoin(familyMembers, eq(familyMembers.id, tasks.familyMemberId))
      .where(
        and(
          eq(tasks.branchId, clinicId),
          which,
          or(
            isNull(tasks.doneAt),
            gte(tasks.doneAt, new Date(Date.now() - DONE_DAYS * DAY_MS)),
          ),
        ),
      )
      .orderBy(
        sql`${tasks.doneAt} desc nulls first`,
        asc(tasks.dueOn),
        sql`array_position(array['high', 'medium', 'low'], ${tasks.priority})`,
        desc(tasks.createdAt),
      )
      .limit(MAX_TASKS);

    return rows
      .filter((row) => branch.canSee(callerId, subjectOf(row)))
      .map((row) => {
        const canEdit = row.createdBy === callerId || branch.isOwner;
        return {
          ...row,
          assigneeIssue: this.assigneeIssue(branch, row),
          canEdit,
          canComplete: canEdit || row.assignedTo === callerId,
        };
      });
  }

  private assigneeIssue(
    branch: Branch,
    row: {
      doneAt: Date | null;
      assignedTo: string | null;
      patientId: string | null;
      familyMemberId: string | null;
    },
  ): AssigneeIssue | null {
    if (row.doneAt) return null;
    if (!row.assignedTo || !branch.staff.has(row.assignedTo)) return 'left';
    return branch.canSee(row.assignedTo, subjectOf(row))
      ? null
      : 'cannot_see_patient';
  }

  private async branch(clinicId: string, callerId: string): Promise<Branch> {
    const organisationId = await this.patientMerges.organisationOf(clinicId);
    const [staffRows, assigned, { shownAs }] = await Promise.all([
      this.db
        .select({
          userId: clinicStaff.userId,
          role: clinicStaff.role,
          fullName: sql<
            string | null
          >`coalesce(${practitioners.fullName}, ${clinicStaff.fullName}, ${authUsers.email})`,
        })
        .from(clinicStaff)
        .innerJoin(authUsers, eq(authUsers.id, clinicStaff.userId))
        .leftJoin(practitioners, eq(practitioners.id, clinicStaff.userId))
        .where(
          and(
            eq(clinicStaff.clinicId, clinicId),
            eq(clinicStaff.status, 'active'),
          ),
        ),
      this.db
        .select({
          userId: patientAssignments.juniorDoctorUserId,
          patientId: patientAssignments.patientId,
          familyMemberId: patientAssignments.familyMemberId,
        })
        .from(patientAssignments)
        .where(eq(patientAssignments.clinicId, clinicId)),
      this.patientMerges.resolver(organisationId),
    ]);
    const staff = new Map(staffRows.map((s) => [s.userId, s]));
    const key = (userId: string, s: Subject) =>
      `${userId} ${shownAs(careKey(s))}`;
    const allowed = new Set(assigned.map((a) => key(a.userId, a)));
    return {
      staff,
      isOwner: staff.get(callerId)?.role === 'owner',
      canSee: (userId, subject) =>
        !subject ||
        staff.get(userId)?.role !== 'junior_doctor' ||
        allowed.has(key(userId, subject)),
    };
  }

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

  private async tellAssignee(
    clinicId: string,
    callerId: string,
    task: typeof tasks.$inferSelect,
  ) {
    if (!task.assignedTo || task.assignedTo === callerId) return;
    // Awaited: Vercel can freeze the function once the response is sent.
    await this.eventEmitter.emitAsync(
      EVENT_TASK_ASSIGNED,
      new TaskAssignedEvent(
        clinicId,
        task.assignedTo,
        callerId,
        task.priority,
        task.dueOn,
      ),
    );
  }
}
