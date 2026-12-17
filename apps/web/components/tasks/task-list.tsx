import { CalendarDays, Pencil, Plus, Trash2, TriangleAlert, UserRound } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { TaskPriority } from "@careconnect/validation";
import { deleteTaskAction, saveTaskAction, setTaskDoneAction } from "@/app/[locale]/(clinic)/task-actions";
import { searchSchedulePatientsAction } from "@/app/[locale]/(clinic)/schedule-actions";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Modal } from "@/components/ui/overlay";
import { Link } from "@/i18n/navigation";
import type { Task, TaskAssignee } from "@/lib/api/tasks";
import { addDays } from "@/lib/add-days";
import { clinicTodayIso, formatClinicDay } from "@/lib/format-time";
import { recordPath } from "@/lib/record-path";
import { TaskCheckbox } from "./task-checkbox";
import { TaskFields } from "./task-fields";

const PRIORITY_TONE: Record<TaskPriority, BadgeTone> = { high: "red", medium: "orange", low: "gray" };

/** Where the tasks are and who's looking: the same for every task on a page. */
export interface TaskContext {
  locale: string;
  clinicSlug: string;
  clinicId: string;
  me: string;
  assignees: TaskAssignee[];
  /** Whether they can search for and open patients (billing staff can't). */
  patients: boolean;
}

/** The "New task" button and its dialog. */
export async function NewTask({
  context,
  about,
  variant = "primary",
}: {
  context: TaskContext;
  about?: { patientId: string; familyMemberId: string | null; fullName: string };
  variant?: "primary" | "link";
}) {
  const t = await getTranslations("clinic.tasks");
  const { locale, clinicSlug, clinicId, me, assignees, patients } = context;
  return (
    <div>
      <Modal
        triggerVariant={variant}
        trigger={
          <>
            <Plus aria-hidden className="size-4" />
            {t("new")}
          </>
        }
        title={t("new")}
        formAction={saveTaskAction.bind(null, locale, clinicSlug, clinicId, undefined)}
        submitLabel={t("add")}
      >
        <TaskFields
          assignees={assignees}
          me={me}
          today={clinicTodayIso()}
          about={about}
          searchPatients={patients && !about ? searchSchedulePatientsAction.bind(null, clinicId) : undefined}
        />
      </Modal>
    </div>
  );
}

/** Tasks as rows: tick, what and who, when, how urgent. */
export async function TaskList({
  tasks,
  context,
  compact = false,
  hidePatient = false,
  everyone = false,
}: {
  tasks: Task[];
  context: TaskContext;
  /** On the dashboard and the record: no details, editing or deleting. */
  compact?: boolean;
  hidePatient?: boolean;
  /** Other people's are listed too, so the reader's own say so. */
  everyone?: boolean;
}) {
  const t = await getTranslations("clinic.tasks");
  const { locale, clinicSlug, clinicId, me, assignees, patients } = context;
  const today = clinicTodayIso();
  const tomorrow = addDays(today, 1);

  const due = (task: Task) => {
    const date = formatClinicDay(task.dueOn, locale);
    if (task.doneAt) {
      return { late: false, label: t("doneOn", { date: formatClinicDay(task.doneAt, locale), name: task.doneByName ?? "—" }) };
    }
    if (task.dueOn < today) return { late: true, label: t("overdueSince", { date }) };
    if (task.dueOn === today) return { late: false, label: t("dueToday") };
    if (task.dueOn === tomorrow) return { late: false, label: t("dueTomorrow") };
    return { late: false, label: t("due", { date }) };
  };
  /** Who it's between, as far as the reader doesn't know: their own tasks say only who gave them. */
  const people = (task: Task) => {
    const mine = task.assignedTo === me;
    const to = mine ? everyone && t("forMe") : t("for", { name: task.assigneeName ?? "—" });
    const from =
      task.createdBy !== me &&
      (!task.createdBy || task.createdBy !== task.assignedTo) &&
      t("from", { name: task.createdByName ?? "—" });
    return [to, from].filter(Boolean).join(" · ");
  };

  return (
    <ul className="divide-y divide-border">
      {tasks.map((task) => {
        const { late, label } = due(task);
        const between = people(task);
        return (
          <li key={task.id} data-task={task.title} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
            {task.canComplete ? (
              <TaskCheckbox
                done={!!task.doneAt}
                label={t("markDone", { title: task.title })}
                action={setTaskDoneAction.bind(null, locale, clinicSlug, clinicId, task.id)}
              />
            ) : (
              // Someone else's, seen on a patient's record.
              <span aria-hidden className="size-5 shrink-0" />
            )}
            <div className="min-w-0 flex-1">
              <p
                dir="auto"
                className={`text-sm font-semibold break-words rtl:text-right ${task.doneAt ? "text-text-muted line-through" : "text-text"}`}
              >
                {task.title}
              </p>
              {task.details && !compact && (
                <p dir="auto" className="mt-0.5 text-sm break-words whitespace-pre-wrap text-text-muted rtl:text-right">
                  {task.details}
                </p>
              )}
              <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-text-muted rtl:leading-loose">
                <span className={`inline-flex items-center gap-1 ${late ? "font-semibold text-danger-fg" : ""}`}>
                  <CalendarDays aria-hidden className="size-3.5 shrink-0" />
                  {label}
                </span>
                {task.patientId && !hidePatient && (
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <UserRound aria-hidden className="size-3.5 shrink-0" />
                    {patients ? (
                      <Link
                        href={recordPath(clinicSlug, { patientId: task.patientId, familyMemberId: task.familyMemberId })}
                        className="font-semibold text-primary-700 hover:text-primary-800"
                      >
                        <bdi>{task.patientName}</bdi>
                      </Link>
                    ) : (
                      <bdi>{task.patientName}</bdi>
                    )}
                  </span>
                )}
                {between && <span>{between}</span>}
              </p>
              {task.assigneeIssue && task.canEdit && (
                <p className="mt-1 flex items-start gap-1 text-xs font-semibold text-warning-fg">
                  <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
                  {t(`issues.${task.assigneeIssue}`)}
                </p>
              )}
              {task.canEdit && !compact && (
                <div className="mt-1 flex flex-wrap gap-x-4">
                  {!task.doneAt && (
                    <Modal
                      triggerVariant="link"
                      trigger={
                        <>
                          <Pencil aria-hidden className="size-3.5" />
                          {t("edit")} <span className="sr-only">{task.title}</span>
                        </>
                      }
                      title={t("editTitle")}
                      formAction={saveTaskAction.bind(null, locale, clinicSlug, clinicId, task.id)}
                      submitLabel={t("save")}
                    >
                      <TaskFields task={task} assignees={assignees} me={me} today={today} />
                    </Modal>
                  )}
                  <Modal
                    triggerVariant="link"
                    trigger={
                      <>
                        <Trash2 aria-hidden className="size-3.5" />
                        {t("delete")} <span className="sr-only">{task.title}</span>
                      </>
                    }
                    title={t("deleteTitle")}
                    description={<bdi>{task.title}</bdi>}
                    formAction={deleteTaskAction.bind(null, locale, clinicSlug, clinicId, task.id)}
                    submitLabel={t("delete")}
                    submitTone="danger"
                  >
                    <p className="text-sm text-text-muted">{t("deletePrompt")}</p>
                  </Modal>
                </div>
              )}
            </div>
            <Badge tone={task.doneAt ? "gray" : PRIORITY_TONE[task.priority]}>{t(`priority.${task.priority}`)}</Badge>
          </li>
        );
      })}
    </ul>
  );
}
