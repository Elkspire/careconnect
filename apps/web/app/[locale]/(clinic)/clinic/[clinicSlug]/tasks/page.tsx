import { TASK_SCOPE } from "@careconnect/validation";
import { ListTodo } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AuditNotice } from "@/components/audit-notice";
import { LiveQueue } from "@/components/live-queue";
import { NewTask, TaskList, type TaskContext } from "@/components/tasks/task-list";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Tabs } from "@/components/ui/tabs";
import { unlessRefused } from "@/lib/api/audit";
import { getMe } from "@/lib/api/me";
import { listTaskAssignees, listTasks } from "@/lib/api/tasks";
import { clinicTodayIso } from "@/lib/format-time";
import { can } from "@/lib/staff-access";

/** The caller's tasks, those they gave to others (?tab=given) and, for the owner, everyone's (?tab=all). */
export default async function TasksPage(props: PageProps<"/[locale]/clinic/[clinicSlug]/tasks">) {
  const { locale, clinicSlug } = await props.params;
  const { tab } = await props.searchParams;
  const [t, tc, me] = await Promise.all([getTranslations("clinic.tasks"), getTranslations("clinic"), getMe()]);
  const staffCtx = me.clinicStaff.find((s) => s.clinicSlug === clinicSlug && s.status === "active");
  if (!staffCtx) notFound();
  const patients = can(staffCtx, "viewRecords") || can(staffCtx, "manageSchedule");
  if (!patients && !can(staffCtx, "billingPayments")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={tc("accessDenied")} />
      </div>
    );
  }
  const { clinicId } = staffCtx;
  const scopes = TASK_SCOPE.filter((s) => s !== "all" || staffCtx.role === "owner");
  const scope = scopes.find((s) => s === tab) ?? "mine";
  // Null: the API couldn't record the look, so it refused it.
  const [tasks, assignees] = await Promise.all([
    unlessRefused(listTasks(clinicId, scope)),
    listTaskAssignees(clinicId),
  ]);
  const context: TaskContext = { locale, clinicSlug, clinicId, me: me.id, assignees, patients };

  const today = clinicTodayIso();
  const open = tasks?.filter((task) => !task.doneAt) ?? [];
  const sections = [
    { key: "overdue", tasks: open.filter((task) => task.dueOn < today) },
    { key: "today", tasks: open.filter((task) => task.dueOn === today) },
    { key: "upcoming", tasks: open.filter((task) => task.dueOn > today) },
    { key: "done", tasks: tasks?.filter((task) => task.doneAt) ?? [] },
  ] as const;
  const base = `/clinic/${clinicSlug}/tasks`;

  return (
    <div className="max-w-4xl">
      <PageHeader
        icon={ListTodo}
        kicker={staffCtx.clinicName}
        title={t("heading")}
        description={t("subtitle")}
        actions={<NewTask context={context} />}
      />
      <Tabs
        label={t("heading")}
        active={scope}
        items={scopes.map((s) => ({
          key: s,
          label: t(`scope.${s}`),
          href: s === "mine" ? base : `${base}?tab=${s}`,
          ...(s === scope && tasks && { count: open.length }),
        }))}
      />
      {!tasks && <AuditNotice kind="refused" />}
      {tasks?.length === 0 && <EmptyState icon={ListTodo} title={t(`empty.${scope}`)} description={t("emptyHint")} />}
      <div className="flex flex-col gap-5">
        {sections.map(
          ({ key, tasks: rows }) =>
            rows.length > 0 && (
              <Card as="section" key={key}>
                <h2 className="mb-3 text-base font-bold text-text">{t(`sections.${key}`, { count: rows.length })}</h2>
                <TaskList tasks={rows} context={context} everyone={scope === "all"} />
              </Card>
            ),
        )}
      </div>
      <LiveQueue branchId={clinicId} />
    </div>
  );
}
