import { DASHBOARD_WIDGET, type DashboardWidget } from "@careconnect/validation";
import { CalendarDays, CalendarRange, Clock3, LayoutDashboard, Settings2, Users, Wallet } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { AuditNotice } from "@/components/audit-notice";
import { QueueWidget } from "@/components/dashboard/queue-widget";
import { RiskMix } from "@/components/dashboard/risk-mix";
import { WidgetPicker } from "@/components/dashboard/widget-picker";
import { LiveQueue } from "@/components/live-queue";
import { RequestsCard } from "@/components/schedule/requests-card";
import { TasksWidget } from "@/components/tasks/tasks-widget";
import { Alert } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import { KpiCard, KpiGrid } from "@/components/ui/kpi-card";
import { Modal } from "@/components/ui/overlay";
import { PageHeader } from "@/components/ui/page-header";
import { VitalAlerts } from "@/components/vital-alerts";
import { Link } from "@/i18n/navigation";
import { intlLocale } from "@/i18n/routing";
import { unlessRefused } from "@/lib/api/audit";
import {
  getDashboard,
  getPractitionerConfig,
  listAppointmentRequests,
  listToday,
  listVitalAlerts,
  type TodayAppointment,
} from "@/lib/api/clinic";
import { getMe } from "@/lib/api/me";
import { listTaskAssignees, listTasks } from "@/lib/api/tasks";
import { formatFee } from "@/lib/format-fee";
import { can } from "@/lib/staff-access";
import { averageWaitMinutes, isWaiting } from "@/lib/waiting-now";
import { saveDashboardAction } from "../../../actions";
import { acceptRequestAction, declineRequestAction } from "../../../schedule-actions";

/** Morning, afternoon or evening in Pakistan. */
function partOfDay(): "morning" | "afternoon" | "evening" {
  const hour = Number(
    new Date().toLocaleString("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", hourCycle: "h23" }),
  );
  return hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
}

/** The KPIs take the whole width; the rest go two across, and one left alone gets the row. */
function fullWidth(shown: DashboardWidget[]): Set<DashboardWidget> {
  const full = new Set<DashboardWidget>();
  let alone: DashboardWidget | null = null;
  for (const widget of shown) {
    if (widget === "kpis") {
      full.add(widget);
      if (alone) full.add(alone);
      alone = null;
    } else {
      alone = alone ? null : widget;
    }
  }
  if (alone) full.add(alone);
  return full;
}

/**
 * The practice at a glance: the widgets this person chose, in their order,
 * less any their role can't use here. Live, like the queue.
 */
export default async function ClinicDashboardPage(props: PageProps<"/[locale]/clinic/[clinicSlug]/dashboard">) {
  const { locale, clinicSlug } = await props.params;
  const sp = await props.searchParams;
  const [t, tc, tSchedule, tVisit, me] = await Promise.all([
    getTranslations("clinic.dashboard"),
    getTranslations("clinic"),
    getTranslations("clinic.schedule"),
    getTranslations("visitTypes"),
    getMe(),
  ]);
  const staffCtx = me.clinicStaff.find((s) => s.clinicSlug === clinicSlug && s.status === "active");
  if (!staffCtx) notFound();
  const canSchedule = can(staffCtx, "manageSchedule");
  if (!canSchedule && !can(staffCtx, "viewRecords")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={tc("accessDenied")} />
      </div>
    );
  }

  const { clinicId } = staffCtx;
  const allowed: Record<DashboardWidget, boolean> = {
    kpis: true,
    alerts: can(staffCtx, "editRecords"),
    requests: can(staffCtx, "acceptAppointmentRequests"),
    queue: canSchedule,
    tasks: true,
    risk: true,
  };
  // One round trip, not two: the reads a widget may need start with the
  // dashboard itself, chosen by what the role may see; the alerts and tasks
  // lists are recorded as looked at, so they wait until their widget is shown.
  const dashboard = getDashboard(clinicId).then((d) => {
    const shown = d.widgets.filter((w) => w.visible && allowed[w.widget]).map((w) => w.widget);
    return { ...d, shown, shows: (widget: DashboardWidget) => shown.includes(widget) };
  });
  const [{ widgets, patients, collected, shown, shows }, today, alerts, requests, workingHours, tasks, assignees] =
    await Promise.all([
      dashboard,
      canSchedule ? listToday(clinicId) : null,
      // Null: the API couldn't record the look, so it refused it.
      dashboard.then((d) => (d.shows("alerts") ? unlessRefused(listVitalAlerts(clinicId)) : null)),
      allowed.requests ? listAppointmentRequests(clinicId) : null,
      staffCtx.role === "owner" ? getPractitionerConfig(clinicId) : undefined,
      dashboard.then((d) => (d.shows("tasks") ? unlessRefused(listTasks(clinicId, "mine")) : null)),
      listTaskAssignees(clinicId),
    ]);

  const number = (n: number) => n.toLocaleString(intlLocale(locale));
  const kpis = (visits: TodayAppointment[] | null) => {
    const waiting = visits?.filter(isWaiting) ?? [];
    const wait = averageWaitMinutes(waiting);
    const types = (["in_clinic", "video", "audio", "home"] as const)
      .map((type) => ({ type, count: visits?.filter((a) => a.visitType === type).length ?? 0 }))
      .filter(({ count }) => count > 0);
    return (
      <KpiGrid>
        {visits && (
          <>
            <KpiCard
              icon={CalendarDays}
              value={number(visits.length)}
              label={t("kpi.today")}
              hint={types.map(({ type, count }) => `${number(count)} ${tVisit(type)}`).join(" · ")}
            />
            <KpiCard
              icon={Clock3}
              tone="amber"
              value={number(waiting.length)}
              label={t("kpi.waiting")}
              hint={wait === null ? t("kpi.nobodyWaiting") : t("kpi.averageWait", { minutes: wait })}
            />
          </>
        )}
        {patients && (
          <KpiCard
            icon={Users}
            tone="blue"
            value={number(patients.active)}
            label={t("kpi.patients")}
            hint={t("kpi.newThisMonth", { count: patients.newThisMonth })}
          />
        )}
        {collected && (
          <KpiCard
            icon={Wallet}
            tone="purple"
            value={formatFee(collected.today, locale)}
            label={t("kpi.collected")}
            hint={
              collected.month === null
                ? t("kpi.afterRefunds")
                : t("kpi.month", { amount: formatFee(collected.month, locale) })
            }
          />
        )}
      </KpiGrid>
    );
  };

  const content: Record<DashboardWidget, () => ReactNode> = {
    kpis: () => kpis(today),
    alerts: () =>
      alerts ? (
        <VitalAlerts locale={locale} clinicSlug={clinicSlug} clinicId={clinicId} alerts={alerts} widget />
      ) : (
        <AuditNotice kind="refused" />
      ),
    requests: () => (
      <RequestsCard
        t={tSchedule}
        locale={locale}
        requests={requests ?? []}
        accept={acceptRequestAction.bind(null, locale, clinicSlug, clinicId)}
        decline={declineRequestAction.bind(null, locale, clinicSlug, clinicId)}
        returnTo={`/clinic/${clinicSlug}/dashboard`}
        anyApproval
        title={t("widgets.requests")}
        className="h-full"
      />
    ),
    queue: () => <QueueWidget appointments={today ?? []} clinicSlug={clinicSlug} meId={me.id} />,
    tasks: () =>
      tasks ? (
        <TasksWidget
          tasks={tasks}
          context={{ locale, clinicSlug, clinicId, me: me.id, assignees, patients: true }}
        />
      ) : (
        <AuditNotice kind="refused" />
      ),
    risk: () => patients && <RiskMix patients={patients} clinicSlug={clinicSlug} locale={locale} />,
  };
  const full = fullWidth(shown);
  const name = me.practitioner?.fullName ?? staffCtx.staffName;
  const summary = [
    today && (shows("queue") || shows("kpis")) && t("summary.appointments", { count: today.length }),
    requests && shows("requests") && t("summary.requests", { count: requests.length }),
    alerts && t("summary.alerts", { count: alerts.length }),
  ].filter(Boolean);

  return (
    <div>
      <PageHeader
        icon={LayoutDashboard}
        kicker={staffCtx.clinicName}
        title={name ? t(`greeting.${partOfDay()}`, { name }) : t("heading")}
        description={summary.join(" · ")}
        actions={
          <div className="flex flex-wrap items-start gap-2">
            <div>
              <Modal
                trigger={
                  <>
                    <Settings2 aria-hidden className="size-4" />
                    {t("customize")}
                  </>
                }
                title={t("customizeTitle")}
                description={t("customizePrompt")}
                formAction={saveDashboardAction.bind(null, locale, clinicSlug, clinicId)}
                submitLabel={t("save")}
              >
                <WidgetPicker initial={widgets} available={DASHBOARD_WIDGET.filter((w) => allowed[w])} />
              </Modal>
            </div>
            {canSchedule && (
              <Link
                href={`/clinic/${clinicSlug}/appointments`}
                className="tap-target inline-flex items-center justify-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary no-underline transition hover:bg-primary-800"
              >
                <CalendarRange aria-hidden className="size-4" />
                {t("openSchedule")}
              </Link>
            )}
          </div>
        }
      />

      {sp.notice === "requestGone" && (
        <div className="mb-4">
          <Alert tone="warning" title={tSchedule("errors.requestGone")} />
        </div>
      )}
      {workingHours === null && (
        <div className="mb-5">
          <Alert
            tone="warning"
            title={tc("workingHours.notSetTitle")}
            description={
              <Link href={`/clinic/${clinicSlug}/schedule`} className="font-semibold underline">
                {tc("workingHours.setUpLink")}
              </Link>
            }
          />
        </div>
      )}

      {shown.length === 0 ? (
        <EmptyState icon={LayoutDashboard} title={t("empty")} description={t("emptyHint")} />
      ) : (
        <div className="grid gap-5 xl:grid-cols-2">
          {shown.map((widget) => (
            <div key={widget} data-widget={widget} className={`min-w-0 ${full.has(widget) ? "xl:col-span-2" : ""}`}>
              {content[widget]()}
            </div>
          ))}
        </div>
      )}
      <LiveQueue branchId={clinicId} />
    </div>
  );
}
