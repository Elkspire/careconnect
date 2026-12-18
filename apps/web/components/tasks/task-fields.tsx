"use client";

import { TASK_PRIORITY } from "@careconnect/validation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { chipClasses, inputClasses, PatientPicker, type PatientMatch } from "@/components/schedule/schedule-modals";
import { FormField } from "@/components/ui/form-field";
import type { Task, TaskAssignee } from "@/lib/api/tasks";

/** The New task and Edit task form, inside its dialog. */
export function TaskFields({
  task,
  assignees,
  me,
  today,
  about,
  searchPatients,
}: {
  task?: Task;
  assignees: TaskAssignee[];
  /** The signed-in person: a new task is theirs unless they choose someone else. */
  me: string;
  today: string;
  /** Who a new task is about, when it's added from their record. */
  about?: { patientId: string; familyMemberId: string | null; fullName: string };
  /** Left out when they can't look patients up, or who it's about is settled. */
  searchPatients?: (query: string) => Promise<PatientMatch[]>;
}) {
  const t = useTranslations("clinic.tasks");
  const tRoles = useTranslations("clinic.roles");
  const [patient, setPatient] = useState<PatientMatch | null>(null);
  const others = assignees.filter((a) => a.userId !== me);
  // Someone who has left isn't a choice: pick again.
  const current = task ? (assignees.some((a) => a.userId === task.assignedTo) ? task.assignedTo! : "") : me;
  const patientName = task?.patientName ?? about?.fullName;

  return (
    <div className="flex flex-col gap-4">
      <FormField label={t("fields.title")}>
        <input
          name="title"
          required
          maxLength={200}
          dir="auto"
          defaultValue={task?.title}
          placeholder={t("fields.titlePlaceholder")}
          className={inputClasses}
        />
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={t("fields.assignee")}>
          <select name="assignedTo" required defaultValue={current} className={inputClasses}>
            {!current && <option value="">{t("fields.chooseAssignee")}</option>}
            {assignees.some((a) => a.userId === me) && <option value={me}>{t("me")}</option>}
            {others.map((a) => (
              <option key={a.userId} value={a.userId}>
                {a.fullName ? `${a.fullName} · ${tRoles(a.role)}` : tRoles(a.role)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label={t("fields.dueOn")}>
          <input
            type="date"
            name="dueOn"
            required
            // An overdue task can keep its date.
            min={task && task.dueOn < today ? task.dueOn : today}
            defaultValue={task?.dueOn ?? today}
            className={inputClasses}
          />
        </FormField>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-xs font-semibold text-text-label">{t("fields.priority")}</legend>
        <div className="flex flex-wrap gap-2">
          {TASK_PRIORITY.map((p) => (
            <label key={p}>
              <input
                type="radio"
                name="priority"
                value={p}
                defaultChecked={p === (task?.priority ?? "medium")}
                className="peer sr-only"
              />
              <span className={chipClasses}>{t(`priority.${p}`)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {patientName ? (
        <p className="text-sm text-text-muted">
          {t.rich("aboutPatient", { name: patientName, b: (chunks) => <bdi className="font-semibold text-text">{chunks}</bdi> })}
          {about && (
            <>
              <input type="hidden" name="patientId" value={about.patientId} />
              <input type="hidden" name="familyMemberId" value={about.familyMemberId ?? ""} />
            </>
          )}
        </p>
      ) : (
        searchPatients && (
          <div role="group" aria-label={t("fields.patient")}>
            <p className="mb-1.5 text-xs font-semibold text-text-label">{t("fields.patient")}</p>
            <PatientPicker patient={patient} onPick={setPatient} search={searchPatients} />
          </div>
        )
      )}
      <FormField label={t("fields.details")}>
        <textarea
          name="details"
          rows={3}
          maxLength={1000}
          dir="auto"
          defaultValue={task?.details ?? ""}
          className={inputClasses}
        />
      </FormField>
    </div>
  );
}
