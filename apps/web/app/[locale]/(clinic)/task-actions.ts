"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { createTaskSchema, TASK_REFUSAL, updateTaskSchema } from "@careconnect/validation";
import { changeResult, orSavedUnrecorded } from "@/lib/api/audit";
import { ApiError } from "@/lib/api/authedFetch";
import { createTask, deleteTask, setTaskDone, updateTask } from "@/lib/api/tasks";
import type { FormResult } from "@/lib/form-result";

/** The Tasks page, the dashboard and the patient's record all show them. */
function revalidateTasks(locale: string, clinicSlug: string): void {
  revalidatePath(`/${locale}/clinic/${clinicSlug}`, "layout");
}

/** Gives a new task, or changes the one with this id (who it's about stays). */
export async function saveTaskAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  taskId: string | undefined,
  formData: FormData,
): Promise<FormResult> {
  const t = await getTranslations("clinic.tasks");
  const text = (name: string) => String(formData.get(name) ?? "");
  const patientId = text("patientId");
  const input = {
    title: text("title"),
    details: text("details"),
    priority: text("priority"),
    dueOn: text("dueOn"),
    assignedTo: text("assignedTo"),
    patient: patientId ? { patientId, familyMemberId: text("familyMemberId") || null } : null,
  };
  const parsed = taskId ? updateTaskSchema.safeParse(input) : createTaskSchema.safeParse(input);
  if (!parsed.success) return { status: "error", message: t("errors.incomplete") };
  try {
    const result = await changeResult(
      taskId ? updateTask(clinicId, taskId, parsed.data) : createTask(clinicId, createTaskSchema.parse(input)),
      t(taskId ? "saved" : "added"),
    );
    revalidateTasks(locale, clinicSlug);
    return result;
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    const refusal = TASK_REFUSAL.find((code) => code === err.code);
    if (refusal) return { status: "error", message: t(`errors.${refusal}`) };
    // Done or deleted meanwhile, or the patient isn't theirs to see any more.
    if (err.status === 404) return { status: "error", message: t("errors.gone") };
    throw err;
  }
}

/** Ticks a task off, or reopens it. Deleted meanwhile: the list reloads without it. */
export async function setTaskDoneAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  taskId: string,
  done: boolean,
): Promise<void> {
  try {
    await orSavedUnrecorded(setTaskDone(clinicId, taskId, done));
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
  revalidateTasks(locale, clinicSlug);
}

export async function deleteTaskAction(
  locale: string,
  clinicSlug: string,
  clinicId: string,
  taskId: string,
): Promise<void> {
  try {
    await orSavedUnrecorded(deleteTask(clinicId, taskId));
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404)) throw err;
  }
  revalidateTasks(locale, clinicSlug);
}
