import { getTranslations } from "next-intl/server";
import { Card } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";
import type { Task } from "@/lib/api/tasks";
import { clinicTodayIso } from "@/lib/format-time";
import { NewTask, TaskList, type TaskContext } from "./task-list";

const SHOWN = 6;

/** "My tasks" on the dashboard: how far today's have got, then what's next. */
export async function TasksWidget({ tasks, context }: { tasks: Task[]; context: TaskContext }) {
  const t = await getTranslations("clinic.tasks");
  const today = clinicTodayIso();
  const open = tasks.filter((task) => !task.doneAt);
  const doneToday = tasks.filter((task) => task.doneAt && clinicTodayIso(new Date(task.doneAt)) === today);
  const total = open.filter((task) => task.dueOn <= today).length + doneToday.length;
  const percent = total === 0 ? 0 : Math.round((doneToday.length / total) * 100);
  const shown = [...open, ...doneToday].slice(0, SHOWN);

  return (
    <Card as="section" className="flex h-full flex-col">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-text">{t("mineHeading")}</h2>
          {total > 0 && (
            <p className="text-xs text-text-muted rtl:leading-loose">{t("progress", { done: doneToday.length, total })}</p>
          )}
        </div>
        <Link
          href={`/clinic/${context.clinicSlug}/tasks`}
          className="text-sm font-semibold text-primary-700 hover:text-primary-800"
        >
          {t("openAll", { count: open.length })}
        </Link>
      </div>
      {total > 0 && (
        <div aria-hidden className="mb-4 h-2 overflow-hidden rounded-full bg-surface-muted">
          <div className="h-full rounded-full bg-primary-600" style={{ width: `${percent}%` }} />
        </div>
      )}
      {shown.length === 0 ? (
        <p className="rounded-lg bg-surface-muted py-6 text-center text-sm text-text-muted">{t("empty.mine")}</p>
      ) : (
        <TaskList tasks={shown} context={context} compact />
      )}
      <div className="mt-auto pt-3">
        <NewTask context={context} variant="link" />
      </div>
    </Card>
  );
}
