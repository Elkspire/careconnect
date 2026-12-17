import { getTranslations } from "next-intl/server";
import { AuditNotice } from "@/components/audit-notice";
import { NewTask, TaskList, type TaskContext } from "@/components/tasks/task-list";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { Task } from "@/lib/api/tasks";

const DONE_SHOWN = 3;

/** On the record: what anyone here still has to do for this patient, and the last few done. */
export async function RecordTasks({
  tasks,
  context,
  about,
}: {
  /** Null: the API couldn't record the look, so it refused it. */
  tasks: Task[] | null;
  context: TaskContext;
  about: { patientId: string; familyMemberId: string | null; fullName: string };
}) {
  const t = await getTranslations("clinic.tasks");
  if (!tasks) return <AuditNotice kind="refused" />;
  const open = tasks.filter((task) => !task.doneAt);
  const shown = [...open, ...tasks.filter((task) => task.doneAt).slice(0, DONE_SHOWN)];
  return (
    <Card as="section">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-base font-bold text-text">{t("heading")}</h2>
        {open.length > 0 && <Badge tone="orange">{t("openCount", { count: open.length })}</Badge>}
      </div>
      {shown.length === 0 ? (
        <p className="text-sm text-text-muted">{t("empty.patient")}</p>
      ) : (
        <TaskList tasks={shown} context={context} hidePatient everyone />
      )}
      <div className="mt-3">
        <NewTask context={context} about={about} variant="link" />
      </div>
    </Card>
  );
}
