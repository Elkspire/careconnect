import type { ClinicStaffRole } from "@careconnect/shared-types";
import type { CreateTaskInput, TaskPriority, TaskScope, UpdateTaskInput } from "@careconnect/validation";
import { authedFetch, parseJsonOrThrow } from "./authedFetch";

export interface Task {
  id: string;
  title: string;
  details: string | null;
  priority: TaskPriority;
  /** YYYY-MM-DD, a day in Pakistan. */
  dueOn: string;
  patientId: string | null;
  familyMemberId: string | null;
  patientName: string | null;
  patientMrn: string | null;
  assignedTo: string | null;
  assigneeName: string | null;
  /** Open, but whoever has it can't do it: it needs giving to someone else. */
  assigneeIssue: "left" | "cannot_see_patient" | null;
  createdBy: string | null;
  createdByName: string | null;
  doneAt: string | null;
  doneByName: string | null;
  canEdit: boolean;
  canComplete: boolean;
}

export interface TaskAssignee {
  userId: string;
  role: ClinicStaffRole;
  fullName: string | null;
}

/** Open ones, soonest first, then those done in the last 30 days. */
export async function listTasks(clinicId: string, scope: TaskScope): Promise<Task[]> {
  const res = await authedFetch(`/clinics/${clinicId}/tasks?scope=${scope}`);
  return parseJsonOrThrow(res, "List tasks");
}

/** Everyone's tasks about one patient. */
export async function listPatientTasks(clinicId: string, patientId: string, familyMemberId?: string): Promise<Task[]> {
  const who = familyMemberId ? `${patientId}/family/${familyMemberId}` : patientId;
  const res = await authedFetch(`/clinics/${clinicId}/patients/${who}/tasks`);
  return parseJsonOrThrow(res, "List patient tasks");
}

export async function listTaskAssignees(clinicId: string): Promise<TaskAssignee[]> {
  const res = await authedFetch(`/clinics/${clinicId}/tasks/assignees`);
  return parseJsonOrThrow(res, "List task assignees");
}

export async function createTask(clinicId: string, input: CreateTaskInput): Promise<{ id: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/tasks`, { method: "POST", body: JSON.stringify(input) });
  return parseJsonOrThrow(res, "Create task");
}

export async function updateTask(clinicId: string, taskId: string, input: UpdateTaskInput): Promise<{ id: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/tasks/${taskId}`, { method: "PUT", body: JSON.stringify(input) });
  return parseJsonOrThrow(res, "Update task");
}

export async function setTaskDone(clinicId: string, taskId: string, done: boolean): Promise<{ id: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/tasks/${taskId}/done`, {
    method: "POST",
    body: JSON.stringify({ done }),
  });
  return parseJsonOrThrow(res, "Set task done");
}

export async function deleteTask(clinicId: string, taskId: string): Promise<{ id: string }> {
  const res = await authedFetch(`/clinics/${clinicId}/tasks/${taskId}`, { method: "DELETE" });
  return parseJsonOrThrow(res, "Delete task");
}
