import { z } from "zod";

/** Most urgent first. */
export const TASK_PRIORITY = ["high", "medium", "low"] as const;
export type TaskPriority = (typeof TASK_PRIORITY)[number];

/** Whose tasks: the caller's own, those they gave to others, or the whole branch's (owner). */
export const TASK_SCOPE = ["mine", "given", "all"] as const;
export type TaskScope = (typeof TASK_SCOPE)[number];

export const listTasksSchema = z.object({ scope: z.enum(TASK_SCOPE).default("mine") });

const isRealDay = (day: string) => {
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
};

export const updateTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  details: z
    .string()
    .trim()
    .max(1000)
    .nullish()
    .transform((v) => v || null),
  priority: z.enum(TASK_PRIORITY),
  /** A day in Pakistan. */
  dueOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isRealDay, "Not a date"),
  assignedTo: z.string().uuid(),
});
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;

/** Who it's about is chosen once: a task for someone else is a new task. */
export const createTaskSchema = updateTaskSchema.extend({
  patient: z
    .object({ patientId: z.string().uuid(), familyMemberId: z.string().uuid().nullable() })
    .nullish()
    .transform((v) => v ?? null),
});
export type CreateTaskInput = z.infer<typeof createTaskSchema>;

export const taskDoneSchema = z.object({ done: z.boolean() });

/** `code` on the API's 400 when a task can't be given as asked. */
export const TASK_REFUSAL = ["assignee_gone", "assignee_not_assigned", "due_in_past"] as const;
export type TaskRefusal = (typeof TASK_REFUSAL)[number];
