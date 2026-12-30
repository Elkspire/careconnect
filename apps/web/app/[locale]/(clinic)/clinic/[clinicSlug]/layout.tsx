import {
  BarChart3,
  Bell,
  BellRing,
  CalendarDays,
  CalendarRange,
  Clock,
  LayoutDashboard,
  ListTodo,
  MessageSquare,
  LockKeyhole,
  Mail,
  ScrollText,
  MonitorCheck,
  PenLine,
  ShieldCheck,
  Star,
  TriangleAlert,
  UserCog,
  UserX,
  Users,
  MoonStar,
  Sparkles,
  Receipt,
} from "lucide-react";
import { redirect } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { getMe } from "@/lib/api/me";
import { clinicUnreadChats } from "@/lib/api/chat";
import { ChatNavBadge } from "@/components/chat/chat-nav-badge";
import { Link } from "@/i18n/navigation";
import { AppShell } from "@/components/shell/app-shell";
import { BranchSwitcher } from "@/components/shell/branch-switcher";
import { GlobalSearch } from "@/components/shell/global-search";
import { IdleSignOut } from "@/components/idle-sign-out";
import type { StaffPermissionKey } from "@careconnect/shared-types";
import { can, PRACTITIONER_ROLES, staffHome } from "@/lib/staff-access";

const icon = "size-[18px] shrink-0";

export default async function ClinicLayout(
  props: LayoutProps<"/[locale]/clinic/[clinicSlug]">,
) {
  const { clinicSlug } = await props.params;
  const [t, tAccount, format, me] = await Promise.all([
    getTranslations("clinic"),
    getTranslations("account"),
    getFormatter(),
    getMe(),
  ]);
  // Same lookup resolveClinicStaffBySlug does, inlined so the one /me call
  // also feeds the branch switcher below.
  const activeClinics = me.clinicStaff.filter((s) => s.status === "active");
  const staffCtx = activeClinics.find((s) => s.clinicSlug === clinicSlug) ?? null;
  // The clinic asks for an authenticator code on new devices (Security settings).
  // Locked (the front desk's PIN lock): nothing behind the lock screen.
  if (me.screenLocked) {
    redirect("/lock");
  }
  if (staffCtx?.secondStepRequired) {
    redirect("/verify-device");
  }
  const role = staffCtx?.role;
  const base = `/clinic/${clinicSlug}`;
  // No membership here: show everything; each page says it has no access.
  const has = (p: StaffPermissionKey) => !staffCtx || can(staffCtx, p);
  // Requests waiting plus conversations with unread patient messages. A
  // failed count just leaves the badge off.
  const unreadChats =
    staffCtx && can(staffCtx, "messagePatients") ? await clinicUnreadChats(staffCtx.clinicId).catch(() => 0) : 0;

  // Pages someone can't use are left out rather than linking to an
  // "access denied" page — each page still enforces this itself.
  const navItems = [
    ...(has("viewRecords") || has("manageSchedule")
      ? [{ href: `${base}/dashboard`, label: t("nav.dashboard"), icon: <LayoutDashboard aria-hidden className={icon} /> }]
      : []),
    // Anyone on the team can be given a task, billing staff too.
    ...(has("viewRecords") || has("manageSchedule") || has("billingPayments")
      ? [{ href: `${base}/tasks`, label: t("nav.tasks"), icon: <ListTodo aria-hidden className={icon} /> }]
      : []),
    ...(has("manageSchedule")
      ? [
          { href: `${base}/today`, label: t("nav.today"), icon: <CalendarDays aria-hidden className={icon} /> },
          { href: `${base}/appointments`, label: t("nav.appointments"), icon: <CalendarRange aria-hidden className={icon} /> },
        ]
      : []),
    ...(has("viewRecords") || has("manageSchedule")
      ? [{ href: `${base}/patients`, label: t("nav.patients"), icon: <Users aria-hidden className={icon} /> }]
      : []),
    ...(has("messagePatients")
      ? [
          {
            href: `${base}/messages`,
            label: t("nav.messages"),
            icon: <MessageSquare aria-hidden className={icon} />,
            liveBadge: staffCtx ? <ChatNavBadge initial={unreadChats} clinicId={staffCtx.clinicId} /> : undefined,
          },
        ]
      : []),
    // High-acuity alerts are for the clinical staff who take vitals.
    ...(has("editRecords")
      ? [{ href: `${base}/alerts`, label: t("nav.alerts"), icon: <BellRing aria-hidden className={icon} /> }]
      : []),
    ...(has("messagePatients")
      ? [
          { href: `${base}/scheduled-emails`, label: t("nav.scheduledEmails"), icon: <Mail aria-hidden className={icon} /> },
          {
            href: `${base}/delivery-problems`,
            label: t("nav.deliveryProblems"),
            icon: <TriangleAlert aria-hidden className={icon} />,
          },
        ]
      : []),
    // The owner co-signs; whoever needs it sees what's waiting or came back.
    ...(!role || role === "owner" || (has("writePrescriptions") && !has("signWithoutCosign"))
      ? [{ href: `${base}/co-sign`, label: t("nav.cosign"), icon: <PenLine aria-hidden className={icon} /> }]
      : []),
    ...(!role || role === "owner"
      ? [
          { href: `${base}/schedule`, label: t("nav.schedule"), icon: <Clock aria-hidden className={icon} /> },
          { href: `${base}/staff`, label: t("nav.staff"), icon: <UserCog aria-hidden className={icon} /> },
          { href: `${base}/analytics`, label: t("nav.analytics"), icon: <BarChart3 aria-hidden className={icon} /> },
          { href: `${base}/billing`, label: t("nav.billing"), icon: <Receipt aria-hidden className={icon} /> },
          { href: `${base}/reviews`, label: t("nav.reviews"), icon: <Star aria-hidden className={icon} /> },
        { href: `${base}/security`, label: t("nav.security"), icon: <LockKeyhole aria-hidden className={icon} /> },
        {
          href: `${base}/quiet-hours`, label: t("nav.quietHours"), icon: <MoonStar aria-hidden className={icon} />},
          { href: `${base}/ai-notes`, label: t("nav.aiNotes"), icon: <Sparkles aria-hidden className={icon} /> },
          { href: `${base}/audit`, label: t("nav.audit"), icon: <ScrollText aria-hidden className={icon} /> },
        ]
      : []),
    // Practitioners (owner, doctor, junior doctor) have their own
    // verification status; other staff don't.
    ...(!role || PRACTITIONER_ROLES.includes(role)
      ? [{ href: `${base}/verification`, label: t("nav.verification"), icon: <ShieldCheck aria-hidden className={icon} /> }]
      : []),
    { href: `${base}/notifications`, label: t("nav.notifications"), icon: <Bell aria-hidden className={icon} /> },
    // The front desk is its own workspace (queue and check-in on a rail).
    ...(!role || role === "owner" || role === "receptionist"
      ? [{ href: `/desk/${clinicSlug}`, label: t("nav.frontDesk"), icon: <MonitorCheck aria-hidden className={icon} /> }]
      : role === "billing"
        ? [{ href: `/desk/${clinicSlug}/billing`, label: t("nav.frontDesk"), icon: <MonitorCheck aria-hidden className={icon} /> }]
        : []),
  ];

  return (
    <AppShell
      subtitle={t("workspaceLabel")}
      navLabel={t("workspaceLabel")}
      nav={navItems}
      home={staffCtx ? staffHome(staffCtx) : `${base}/today`}
      title={staffCtx?.clinicName ?? ""}
      description={format.dateTime(new Date(), { dateStyle: "full", timeZone: "Asia/Karachi" })}
      actions={
        staffCtx &&
        (can(staffCtx, "viewRecords") || can(staffCtx, "manageSchedule")) && (
          <GlobalSearch
            clinicId={staffCtx.clinicId}
            clinicSlug={clinicSlug}
            patientsHref={`${base}/patients`}
            pages={navItems.map(({ href, label }) => ({ href, label }))}
          />
        )
      }
      user={{
        name: me.practitioner?.fullName ?? staffCtx?.staffName ?? me.patient?.fullName ?? me.email ?? "",
        role: role ? t(`roles.${role}` as "roles.owner") : "",
      }}
      sidebarFooter={
        <div className="flex flex-col gap-3">
          <BranchSwitcher
            heading={t("branchLabel")}
            note={t("accessLoggedNote")}
            current={clinicSlug}
            branches={activeClinics.map((s) => ({
              clinicSlug: s.clinicSlug,
              clinicName: s.clinicName,
              roleLabel: t(`roles.${s.role}` as "roles.owner"),
            }))}
          />
          <Link
            href="/account/delete"
            className="inline-flex items-center gap-1.5 px-1 text-xs font-medium text-navy-fg no-underline transition hover:text-white"
          >
            <UserX aria-hidden className="size-3.5" />
            {tAccount("link")}
          </Link>
        </div>
      }
    >
      {staffCtx?.autoLockIdle && <IdleSignOut lockWithPin={!!me.hasPin} />}
      {props.children}
    </AppShell>
  );
}
