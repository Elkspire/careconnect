import { CalendarDays, LayoutGrid, ListTodo, LockKeyhole, Receipt, ShieldCheck, Stethoscope, Users } from "lucide-react";
import { redirect } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { getMe } from "@/lib/api/me";
import { AppShell } from "@/components/shell/app-shell";
import { GlobalSearch } from "@/components/shell/global-search";
import { SiteHeader } from "@/components/site-header";
import { Alert } from "@/components/ui/alert";
import { IdleSignOut } from "@/components/idle-sign-out";
import { LockScreenControls } from "@/components/lock-screen-controls";
import { can } from "@/lib/staff-access";

const icon = "size-5 shrink-0";
const DESK_ROLES: readonly string[] = ["owner", "receptionist", "billing"];

/**
 * The front desk workspace: the prototype's narrow icon rail for the
 * reception counter. For whoever runs the desk — a receptionist or the
 * owner — and billing staff, who see only Billing; a junior doctor works
 * from the clinic dashboard instead.
 */
export default async function FrontDeskLayout(props: LayoutProps<"/[locale]/desk/[clinicSlug]">) {
  const { locale, clinicSlug } = await props.params;
  const [t, tClinic, format, me] = await Promise.all([
    getTranslations("desk"),
    getTranslations("clinic"),
    getFormatter(),
    getMe(),
  ]);
  const staffCtx = me.clinicStaff.find((s) => s.status === "active" && s.clinicSlug === clinicSlug);

  if (!staffCtx || !DESK_ROLES.includes(staffCtx.role)) {
    return (
      <>
        <SiteHeader />
        <main className="mx-auto w-full max-w-xl flex-1 px-4 py-8">
          <Alert tone="warning" title={tClinic("accessDenied")} />
        </main>
      </>
    );
  }

  // Locked (PIN lock): nothing behind the lock screen.
  if (me.screenLocked) {
    redirect("/lock");
  }
  if (staffCtx.secondStepRequired) {
    redirect("/verify-device");
  }
  const base = `/desk/${clinicSlug}`;
  const runsQueue = can(staffCtx, "manageSchedule");
  const nav = [
    ...(runsQueue
      ? [
          { href: base, label: t("nav.queue"), icon: <LayoutGrid aria-hidden className={icon} />, exact: true },
          { href: `${base}/appointments`, label: t("nav.appointments"), icon: <CalendarDays aria-hidden className={icon} /> },
          { href: `${base}/patients`, label: t("nav.patients"), icon: <Users aria-hidden className={icon} /> },
        ]
      : []),
    ...(can(staffCtx, "billingPayments")
      ? [
          { href: `${base}/billing`, label: t("nav.billing"), icon: <Receipt aria-hidden className={icon} /> },
          { href: `${base}/claims`, label: t("nav.claims"), icon: <ShieldCheck aria-hidden className={icon} /> },
          { href: `${base}/day-close`, label: t("nav.dayClose"), icon: <LockKeyhole aria-hidden className={icon} /> },
        ]
      : []),
    ...(runsQueue || can(staffCtx, "billingPayments") || can(staffCtx, "viewRecords")
      ? [{ href: `/clinic/${clinicSlug}/tasks`, label: t("nav.tasks"), icon: <ListTodo aria-hidden className={icon} /> }]
      : []),
    {
      href: `/clinic/${clinicSlug}/today`,
      label: t("nav.clinic"),
      icon: <Stethoscope aria-hidden className={icon} />,
    },
  ];
  return (
    <AppShell
      variant="rail"
      subtitle={t("workspaceLabel")}
      navLabel={t("workspaceLabel")}
      home={runsQueue ? base : `${base}/billing`}
      title={t("title", { clinic: staffCtx.clinicName })}
      actions={
        <>
          {/* Billing staff alone don't look patients up. */}
          {runsQueue && (
            <GlobalSearch
              clinicId={staffCtx.clinicId}
              clinicSlug={clinicSlug}
              patientsHref={`${base}/patients`}
              pages={nav.map(({ href, label }) => ({ href, label }))}
            />
          )}
          <LockScreenControls hasPin={!!me.hasPin} locale={locale} />
        </>
      }
      description={format.dateTime(new Date(), { dateStyle: "full", timeZone: "Asia/Karachi" })}
      user={{
        name: me.practitioner?.fullName ?? staffCtx.staffName ?? me.patient?.fullName ?? me.email ?? "",
        role: tClinic(`roles.${staffCtx.role}` as "roles.owner"),
      }}
      nav={nav}
    >
      {staffCtx.autoLockIdle && <IdleSignOut lockWithPin={!!me.hasPin} />}
      {props.children}
    </AppShell>
  );
}
