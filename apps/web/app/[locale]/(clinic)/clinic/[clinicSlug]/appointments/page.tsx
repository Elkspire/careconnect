import { CalendarDays, ChevronLeft, ChevronRight, Inbox, X } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { AppointmentStatus } from "@careconnect/shared-types";
import { Link } from "@/i18n/navigation";
import { intlLocale } from "@/i18n/routing";
import {
  getScheduleDay,
  listAppointmentRequests,
  type AppointmentRequest,
  type ScheduleAppointment,
  type ScheduleDoctor,
} from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { clinicTodayIso, formatClinicTime } from "@/lib/format-time";
import { can } from "@/lib/staff-access";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { SubmitButton } from "@/components/ui/submit-button";
import { NewAppointmentModal, RescheduleModal } from "@/components/schedule/schedule-modals";
import { checkInAction } from "../../../actions";
import {
  acceptRequestAction,
  declineRequestAction,
  scheduleSlotsAction,
  searchSchedulePatientsAction,
  staffBookAppointmentAction,
  staffCancelAppointmentAction,
  staffRescheduleAction,
} from "../../../schedule-actions";

/** Pixels per hour on the day grid. */
const HOUR_PX = 96;
const PX_PER_MIN = HOUR_PX / 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;

/** One colour per doctor, for their column dot and chip. */
const DOCTOR_DOTS = ["bg-primary-600", "bg-accent-600", "bg-purple-fg", "bg-warning-fg", "bg-info-fg"];

const buttonClasses =
  "tap-target inline-flex items-center justify-center gap-1.5 rounded-md border border-border-strong bg-surface px-3 py-1.5 text-sm font-semibold text-text no-underline transition hover:bg-surface-muted";
const primaryButtonClasses =
  "tap-target inline-flex items-center justify-center gap-1.5 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800";
const inputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/** How each status looks on the grid. */
const CARD_TONE: Record<AppointmentStatus, string> = {
  requested: "border border-dashed border-warning-fg bg-warning-bg",
  booked: "border border-primary-100 border-s-[3px] border-s-primary-600 bg-primary-50",
  checked_in: "border border-success-fg/30 border-s-[3px] border-s-success-fg bg-success-bg",
  completed: "border border-border border-s-[3px] border-s-text-faint bg-surface-muted text-text-muted",
  cancelled: "border border-border bg-surface-muted text-text-muted",
  no_show: "border border-danger-fg/30 border-s-[3px] border-s-danger-fg bg-danger-bg",
};

const isDate = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Minutes since midnight in Pakistan. */
function pktMinutes(iso: string): number {
  return Math.floor(((Date.parse(iso) + PKT_OFFSET_MS) % DAY_MS) / 60_000);
}

function hhmmMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
}

/** Not yet started: only then can it be moved, accepted or declined. */
function isUpcoming(iso: string): boolean {
  return Date.parse(iso) > Date.now();
}

function durationMinutes(a: { scheduledStart: string; scheduledEnd: string }): number {
  return (Date.parse(a.scheduledEnd) - Date.parse(a.scheduledStart)) / 60_000;
}

function ageOn(dob: string | null, date: string): number | null {
  if (!dob) return null;
  const [y, m, d] = dob.split("-").map(Number);
  const [ty, tm, td] = date.split("-").map(Number);
  if (!y || !m || !d || !ty || !tm || !td) return null;
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");
}

type T = Awaited<ReturnType<typeof getTranslations<"clinic.schedule">>>;

/**
 * The plan's Schedule: one day at the branch with a column per doctor (or
 * as a list), booking and moving appointments for patients, and the
 * patients' own booking requests waiting to be accepted.
 */
export default async function ClinicSchedulePage(props: PageProps<"/[locale]/clinic/[clinicSlug]/appointments">) {
  const { locale, clinicSlug } = await props.params;
  const sp = await props.searchParams;
  const [t, tTypes, staffCtx] = await Promise.all([
    getTranslations("clinic.schedule"),
    getTranslations("onboarding.practitionerTypes"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) {
    notFound();
  }
  if (!can(staffCtx, "manageSchedule")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={t("noAccess")} />
      </div>
    );
  }
  const clinicId = staffCtx.clinicId;
  const canAnswer = can(staffCtx, "acceptAppointmentRequests");

  const today = clinicTodayIso();
  const date = isDate(sp.date) ? sp.date : today;
  const view = sp.view === "list" ? "list" : "day";
  const selectedId = typeof sp.appt === "string" ? sp.appt : undefined;

  const [day, requests] = await Promise.all([
    getScheduleDay(clinicId, date),
    canAnswer ? listAppointmentRequests(clinicId) : Promise.resolve([] as AppointmentRequest[]),
  ]);

  // Doctor chips: all shown unless some are picked.
  const allIds = day.doctors.map((d) => d.practitionerId);
  const picked = typeof sp.doctors === "string" ? sp.doctors.split(",").filter((id) => allIds.includes(id)) : [];
  const shownIds = picked.length > 0 ? picked : allIds;
  const doctors = day.doctors.filter((d) => shownIds.includes(d.practitionerId));
  const dotOf = new Map(day.doctors.map((d, i) => [d.practitionerId, DOCTOR_DOTS[i % DOCTOR_DOTS.length]!]));
  const doctorName = new Map(day.doctors.map((d) => [d.practitionerId, d.fullName]));
  const appointments = day.appointments.filter((a) => shownIds.includes(a.practitionerId));
  const selected = day.appointments.find((a) => a.id === selectedId && !a.hidden);

  const href = (over: { date?: string; view?: string; doctors?: string[]; appt?: string | null }) => {
    const q = new URLSearchParams();
    const nextDate = over.date ?? date;
    if (nextDate !== today) q.set("date", nextDate);
    if ((over.view ?? view) === "list") q.set("view", "list");
    const ids = over.doctors ?? picked;
    if (ids.length > 0 && ids.length < allIds.length) q.set("doctors", ids.join(","));
    const appt = over.appt === undefined ? selectedId : over.appt;
    if (appt) q.set("appt", appt);
    const s = q.toString();
    return `/clinic/${clinicSlug}/appointments${s ? `?${s}` : ""}`;
  };
  const toggleDoctor = (id: string) => {
    const next = shownIds.includes(id) ? shownIds.filter((x) => x !== id) : [...shownIds, id];
    return href({ doctors: next.length === 0 || next.length === allIds.length ? [] : next });
  };

  const loadSlots = scheduleSlotsAction.bind(null, clinicId);
  const reschedule = staffRescheduleAction.bind(null, locale, clinicSlug);
  const dateLabel = new Date(`${date}T12:00:00+05:00`).toLocaleDateString(intlLocale(locale), {
    timeZone: "Asia/Karachi",
    weekday: "long",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const rescheduleFrom = date > today ? date : today;

  return (
    <div>
      <PageHeader icon={CalendarDays} kicker="CareConnect" title={t("heading")} description={t("intro")} />

      {sp.notice === "requestGone" && (
        <div className="mb-4">
          <Alert tone="warning" title={t("errors.requestGone")} />
        </div>
      )}

      <Card padding="sm" className="mb-4">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={href({ date: today, appt: null })} className={buttonClasses}>
            {t("today")}
          </Link>
          <Link href={href({ date: addDays(date, -1), appt: null })} className={buttonClasses} aria-label={t("previousDay")}>
            <ChevronLeft aria-hidden className="size-4 rtl:rotate-180" />
          </Link>
          <Link href={href({ date: addDays(date, 1), appt: null })} className={buttonClasses} aria-label={t("nextDay")}>
            <ChevronRight aria-hidden className="size-4 rtl:rotate-180" />
          </Link>
          <h2 className="mx-1 text-lg font-bold text-text">{dateLabel}</h2>

          {day.doctors.length > 1 && (
            <ul className="flex flex-wrap gap-1.5" aria-label={t("doctorsShown")}>
              {day.doctors.map((d) => {
                const on = shownIds.includes(d.practitionerId);
                return (
                  <li key={d.practitionerId}>
                    <Link
                      href={toggleDoctor(d.practitionerId)}
                      aria-pressed={on}
                      className={`tap-target inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold no-underline transition ${
                        on
                          ? "bg-primary-700 text-text-on-primary hover:bg-primary-800"
                          : "border border-border-strong bg-surface text-text-muted hover:text-text"
                      }`}
                    >
                      <span aria-hidden className={`size-1.5 rounded-full ${on ? "bg-text-on-primary" : dotOf.get(d.practitionerId)}`} />
                      {d.isYou ? t("you") : d.fullName}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="ms-auto flex flex-wrap items-center gap-2">
            <div className="inline-flex overflow-hidden rounded-md border border-border-strong" role="group" aria-label={t("viewLabel")}>
              {(["day", "list"] as const).map((v) => (
                <Link
                  key={v}
                  href={href({ view: v })}
                  aria-current={view === v ? "page" : undefined}
                  className={`tap-target px-3.5 py-1.5 text-sm font-semibold no-underline transition ${
                    view === v ? "bg-primary-700 text-text-on-primary" : "bg-surface text-text hover:bg-surface-muted"
                  }`}
                >
                  {t(v === "day" ? "dayView" : "listView")}
                </Link>
              ))}
            </div>
            {day.doctors.length > 0 && (
              <NewAppointmentModal
                doctors={day.doctors.map((d) => ({ id: d.practitionerId, name: d.isYou ? `${d.fullName} (${t("you")})` : d.fullName }))}
                defaultDoctorId={doctors[0]?.practitionerId ?? allIds[0]!}
                defaultDate={date}
                today={today}
                locale={locale}
                action={staffBookAppointmentAction.bind(null, locale, clinicSlug, clinicId)}
                search={searchSchedulePatientsAction.bind(null, clinicId)}
                loadSlots={loadSlots}
              />
            )}
          </div>
        </div>
      </Card>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0">
          {day.doctors.length === 0 ? (
            <EmptyState icon={CalendarDays} title={t("noDoctors")} description={t("noDoctorsHint")} />
          ) : view === "day" ? (
            <DayGrid
              t={t}
              typeLabel={(type) => tTypes(type as "doctor")}
              locale={locale}
              date={date}
              isToday={date === today}
              doctors={doctors}
              appointments={appointments}
              selectedId={selected?.id}
              dotOf={dotOf}
              linkTo={(id) => href({ appt: id })}
            />
          ) : (
            <ListView
              t={t}
              locale={locale}
              appointments={appointments}
              doctorName={doctorName}
              selectedId={selected?.id}
              linkTo={(id) => href({ appt: id })}
            />
          )}
        </div>

        <aside className="flex flex-col gap-4">
          {selected && (
            <AppointmentPanel
              t={t}
              locale={locale}
              date={date}
              isToday={date === today}
              appointment={selected}
              doctorName={doctorName.get(selected.practitionerId) ?? ""}
              closeHref={href({ appt: null })}
              canAnswer={canAnswer}
              actions={{
                checkIn: checkInAction.bind(null, locale, clinicSlug, clinicId),
                reschedule,
                cancel: staffCancelAppointmentAction.bind(null, locale, clinicSlug),
                accept: acceptRequestAction.bind(null, locale, clinicSlug, clinicId),
                decline: declineRequestAction.bind(null, locale, clinicSlug, clinicId),
              }}
              returnTo={href({})}
              loadSlots={loadSlots}
              rescheduleFrom={rescheduleFrom}
              clinicSlug={clinicSlug}
            />
          )}
          {canAnswer && (
            <RequestsCard
              t={t}
              locale={locale}
              requests={requests}
              accept={acceptRequestAction.bind(null, locale, clinicSlug, clinicId)}
              decline={declineRequestAction.bind(null, locale, clinicSlug, clinicId)}
              returnTo={href({})}
              anyApproval={day.doctors.some((d) => d.requiresApproval)}
            />
          )}
        </aside>
      </div>
    </div>
  );
}

function DayGrid({
  t,
  typeLabel,
  locale,
  date,
  isToday,
  doctors,
  appointments,
  selectedId,
  dotOf,
  linkTo,
}: {
  t: T;
  typeLabel: (type: string) => string;
  locale: string;
  date: string;
  isToday: boolean;
  doctors: ScheduleDoctor[];
  appointments: ScheduleAppointment[];
  selectedId?: string;
  dotOf: Map<string, string>;
  linkTo: (id: string) => string;
}) {
  // From the earliest hour anyone works or is booked to the latest.
  const starts = [
    ...doctors.flatMap((d) => d.hours.map((h) => hhmmMinutes(h.start))),
    ...appointments.map((a) => pktMinutes(a.scheduledStart)),
  ];
  const ends = [
    ...doctors.flatMap((d) => d.hours.map((h) => hhmmMinutes(h.end))),
    ...appointments.map((a) => pktMinutes(a.scheduledStart) + durationMinutes(a)),
  ];
  const gridStart = starts.length > 0 ? Math.floor(Math.min(...starts) / 60) * 60 : 9 * 60;
  const gridEnd = Math.max(gridStart + 60, ends.length > 0 ? Math.min(24 * 60, Math.ceil(Math.max(...ends) / 60) * 60) : 17 * 60);
  const height = (gridEnd - gridStart) * PX_PER_MIN;
  const hours = Array.from({ length: (gridEnd - gridStart) / 60 }, (_, i) => gridStart + i * 60);
  const nowMin = isToday ? pktMinutes(new Date().toISOString()) : null;
  const hourLabel = (minutes: number) =>
    new Date(`${date}T${String(Math.floor(minutes / 60)).padStart(2, "0")}:00:00+05:00`).toLocaleTimeString(
      intlLocale(locale),
      { timeZone: "Asia/Karachi", hour: "numeric" },
    );
  const top = (minutes: number) => (minutes - gridStart) * PX_PER_MIN;
  // Minutes from this day's midnight (PKT), so a block that began the day
  // before, or runs past midnight, is cut to the part on this grid.
  const dayStartMs = Date.parse(`${date}T00:00:00+05:00`);
  const minutesInDay = (iso: string) => (Date.parse(iso) - dayStartMs) / 60_000;
  const clampToGrid = (m: number) => Math.min(Math.max(m, gridStart), gridEnd);
  const bandsOf = (d: ScheduleDoctor) =>
    [
      ...d.breaks.map((b) => ({ key: `b-${b.start}`, from: hhmmMinutes(b.start), to: hhmmMinutes(b.end), label: b.label })),
      ...d.blocks.map((b) => ({ key: `x-${b.startsAt}`, from: minutesInDay(b.startsAt), to: minutesInDay(b.endsAt), label: b.reason })),
    ]
      .map((band) => ({ ...band, from: clampToGrid(band.from), to: clampToGrid(band.to) }))
      .filter((band) => band.to > band.from);
  const columns = `3.5rem repeat(${doctors.length}, minmax(11rem, 1fr))`;
  const hatch =
    "bg-[repeating-linear-gradient(135deg,var(--color-surface-muted)_0_6px,var(--color-surface)_6px_12px)]";

  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface shadow-sm">
      <div className="min-w-fit">
        <div className="grid border-b border-border" style={{ gridTemplateColumns: columns }}>
          <div className="px-2 py-3 text-xs font-semibold text-text-faint">PKT</div>
          {doctors.map((d) => {
            const count = appointments.filter((a) => a.practitionerId === d.practitionerId && a.status !== "requested").length;
            return (
              <div key={d.practitionerId} className="border-s border-border px-3 py-2.5">
                <p className="flex items-center gap-1.5 truncate text-sm font-bold text-text">
                  <span aria-hidden className={`size-2 shrink-0 rounded-full ${dotOf.get(d.practitionerId)}`} />
                  {d.fullName}
                </p>
                <p className="truncate text-xs text-text-muted">
                  {typeLabel(d.practitionerType)} · {t("apptCount", { count })}
                </p>
              </div>
            );
          })}
        </div>

        <div className="relative grid" style={{ gridTemplateColumns: columns, height }}>
          <div className="relative">
            {hours.map((m) => (
              <span key={m} dir="ltr" className="absolute end-2 text-[11px] text-text-faint" style={{ top: top(m) + 4 }}>
                {hourLabel(m)}
              </span>
            ))}
          </div>

          {doctors.map((d) => (
            <div key={d.practitionerId} className={`relative border-s border-border ${hatch}`}>
              {/* Working hours are plain; the rest of the day is hatched. */}
              {!d.onLeave &&
                d.hours.map((h) => (
                  <div
                    key={h.start}
                    className="absolute inset-x-0 bg-surface"
                    style={{ top: top(hhmmMinutes(h.start)), height: (hhmmMinutes(h.end) - hhmmMinutes(h.start)) * PX_PER_MIN }}
                  />
                ))}
              {/* Weekly breaks and one-off blocks: hatched again, with what they're for. */}
              {!d.onLeave &&
                bandsOf(d).map((band) => (
                  <div
                    key={band.key}
                    className={`absolute inset-x-0 flex items-center justify-center overflow-hidden ${hatch}`}
                    style={{ top: top(band.from), height: (band.to - band.from) * PX_PER_MIN }}
                  >
                    <span className="truncate px-2 text-xs font-medium text-text-muted">{band.label}</span>
                  </div>
                ))}
              {hours.map((m) => (
                <div key={m} aria-hidden className="absolute inset-x-0 border-t border-border/70" style={{ top: top(m) }} />
              ))}
              {d.onLeave ? (
                <p className="absolute inset-x-0 top-6 text-center text-xs font-semibold text-text-muted">{t("onLeave")}</p>
              ) : (
                d.hours.length === 0 && (
                  <p className="absolute inset-x-0 top-6 text-center text-xs font-semibold text-text-muted">{t("notWorking")}</p>
                )
              )}

              {appointments
                .filter((a) => a.practitionerId === d.practitionerId)
                .map((a) => {
                  const start = pktMinutes(a.scheduledStart);
                  const h = Math.max(durationMinutes(a) * PX_PER_MIN - 3, 22);
                  // Short visits get one line: name and time; longer ones the reason too.
                  const roomy = h >= 40;
                  const time = formatClinicTime(a.scheduledStart, locale);
                  const body = (
                    <>
                      <span className="flex items-baseline gap-1.5">
                        <b className="min-w-0 truncate text-xs font-bold text-text">
                          {a.hidden ? t("busy") : a.patientFullName}
                        </b>
                        {!roomy && (
                          <span dir="ltr" className="shrink-0 text-[11px] text-text-muted">
                            {time}
                          </span>
                        )}
                        {a.status === "requested" && (
                          <span className="ms-auto shrink-0 text-[10px] font-semibold uppercase text-warning-fg">{t("requestTag")}</span>
                        )}
                        {a.status === "checked_in" && (
                          <span className="ms-auto shrink-0 text-[10px] font-semibold uppercase text-success-fg">{t("inTag")}</span>
                        )}
                      </span>
                      {roomy && (
                        <span className="block truncate text-[11px] text-text-muted">
                          <bdi dir="ltr">{time}</bdi>
                          {a.reason ? ` · ${a.reason}` : ""}
                        </span>
                      )}
                    </>
                  );
                  const className = `absolute inset-x-1.5 overflow-hidden rounded-md px-2 py-1 text-start no-underline shadow-xs ${
                    a.hidden ? "border border-border bg-surface-muted" : CARD_TONE[a.status]
                  } ${a.id === selectedId ? "ring-2 ring-primary-600 ring-offset-1" : ""}`;
                  const style = { top: top(start) + 1, height: h };
                  return a.hidden ? (
                    <div key={a.id} className={className} style={style}>
                      {body}
                    </div>
                  ) : (
                    <Link
                      key={a.id}
                      href={linkTo(a.id)}
                      scroll={false}
                      className={`${className} transition hover:brightness-[0.97]`}
                      style={style}
                      aria-label={`${a.patientFullName}, ${formatClinicTime(a.scheduledStart, locale)}, ${t(`status.${a.status}`)}`}
                    >
                      {body}
                    </Link>
                  );
                })}
            </div>
          ))}

          {nowMin !== null && nowMin >= gridStart && nowMin <= gridEnd && (
            <div aria-hidden className="pointer-events-none absolute inset-x-0 flex items-center" style={{ top: top(nowMin) }}>
              <span className="ms-[3.2rem] size-2 rounded-full bg-danger-fg" />
              <span className="h-px flex-1 bg-danger-fg" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ListView({
  t,
  locale,
  appointments,
  doctorName,
  selectedId,
  linkTo,
}: {
  t: T;
  locale: string;
  appointments: ScheduleAppointment[];
  doctorName: Map<string, string>;
  selectedId?: string;
  linkTo: (id: string) => string;
}) {
  if (appointments.length === 0) {
    return <EmptyState icon={CalendarDays} title={t("noAppointments")} />;
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface shadow-sm">
      <table className="w-full text-sm">
        <thead className="bg-table-head text-start text-xs font-semibold text-text-muted">
          <tr>
            <th scope="col" className="px-4 py-2.5 text-start">{t("columns.time")}</th>
            <th scope="col" className="px-4 py-2.5 text-start">{t("columns.patient")}</th>
            <th scope="col" className="px-4 py-2.5 text-start">{t("columns.doctor")}</th>
            <th scope="col" className="px-4 py-2.5 text-start">{t("columns.reason")}</th>
            <th scope="col" className="px-4 py-2.5 text-start">{t("columns.status")}</th>
          </tr>
        </thead>
        <tbody>
          {appointments.map((a) => (
            <tr
              key={a.id}
              className={`border-t border-table-line ${a.id === selectedId ? "bg-primary-50" : "hover:bg-table-hover"}`}
            >
              <td dir="ltr" className="whitespace-nowrap px-4 py-2.5 text-start font-semibold text-text rtl:text-end">
                {formatClinicTime(a.scheduledStart, locale)}
              </td>
              <td className="px-4 py-2.5">
                {a.hidden ? (
                  <span className="text-text-muted">{t("busy")}</span>
                ) : (
                  <Link href={linkTo(a.id)} scroll={false} className="font-semibold text-primary-700 hover:text-primary-800">
                    {a.patientFullName}
                  </Link>
                )}
                {a.mrn && <span className="block text-xs text-text-faint">{a.mrn}</span>}
              </td>
              <td className="px-4 py-2.5 text-text-muted">{doctorName.get(a.practitionerId)}</td>
              <td className="max-w-64 truncate px-4 py-2.5 text-text-muted">{a.reason ?? "—"}</td>
              <td className="px-4 py-2.5">
                <StatusBadge kind="appointment" status={a.status} label={t(`status.${a.status}`)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AppointmentPanel({
  t,
  locale,
  date,
  isToday,
  appointment: a,
  doctorName,
  closeHref,
  canAnswer,
  actions,
  returnTo,
  loadSlots,
  rescheduleFrom,
  clinicSlug,
}: {
  t: T;
  locale: string;
  date: string;
  isToday: boolean;
  appointment: ScheduleAppointment;
  doctorName: string;
  closeHref: string;
  canAnswer: boolean;
  actions: {
    checkIn: (formData: FormData) => Promise<void>;
    reschedule: Parameters<typeof RescheduleModal>[0]["action"];
    cancel: Parameters<typeof RescheduleModal>[0]["action"];
    accept: (formData: FormData) => Promise<void>;
    decline: Parameters<typeof RescheduleModal>[0]["action"];
  };
  returnTo: string;
  loadSlots: Parameters<typeof RescheduleModal>[0]["loadSlots"];
  rescheduleFrom: string;
  clinicSlug: string;
}) {
  const name = a.patientFullName ?? "";
  const age = ageOn(a.dob, date);
  const facts = [
    age !== null ? t("age", { age }) : null,
    a.gender ? t(`gender.${a.gender}` as "gender.male") : null,
    formatClinicTime(a.scheduledStart, locale),
  ].filter(Boolean);
  const recordHref = a.familyMemberId
    ? `/clinic/${clinicSlug}/patients/${a.patientId}/family/${a.familyMemberId}`
    : `/clinic/${clinicSlug}/patients/${a.patientId}`;
  const upcoming = isUpcoming(a.scheduledStart);

  return (
    <Card className="border-primary-500" padding="md">
      <div className="mb-3 flex items-center justify-between gap-2">
        <Badge tone="teal">{t("appointmentDetails")}</Badge>
        <Link href={closeHref} scroll={false} aria-label={t("closeDetails")} className="tap-target inline-flex items-center justify-center rounded-md text-text-muted hover:text-text">
          <X aria-hidden className="size-4" />
        </Link>
      </div>
      <div className="flex items-center gap-3">
        <span aria-hidden className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-primary-100 text-sm font-bold text-primary-800">
          {initials(name)}
        </span>
        <div className="min-w-0">
          <p className="truncate text-base font-bold text-text">{name}</p>
          <p className="text-xs text-text-muted">
            {facts.map((fact, i) => (
              <span key={i}>
                {i > 0 && " · "}
                <bdi>{fact}</bdi>
              </span>
            ))}
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        <StatusBadge kind="appointment" status={a.status} label={t(`status.${a.status}`)} />
        <Badge tone="gray">{doctorName}</Badge>
        {a.mrn && <Badge tone="gray">{a.mrn}</Badge>}
      </div>

      <dl className="mt-4 text-sm">
        <dt className="text-xs font-semibold text-text-muted">{t("reasonForVisit")}</dt>
        <dd className="mt-0.5 text-text">{a.reason || t("noReason")}</dd>
      </dl>

      <div className="mt-4 flex flex-wrap items-start gap-2">
        {a.status === "requested" && canAnswer && upcoming && (
          <RequestButtons t={t} id={a.id} name={name} accept={actions.accept} decline={actions.decline} returnTo={returnTo} />
        )}
        {a.status === "booked" && isToday && (
          <form action={actions.checkIn}>
            <input type="hidden" name="appointmentId" value={a.id} />
            <SubmitButton className={primaryButtonClasses}>{t("checkIn")}</SubmitButton>
          </form>
        )}
        {a.status === "booked" && upcoming && (
          <div>
            <RescheduleModal
              appointmentId={a.id}
              patientName={name}
              practitionerId={a.practitionerId}
              doctorName={doctorName}
              fromDate={rescheduleFrom}
              locale={locale}
              action={actions.reschedule}
              loadSlots={loadSlots}
            />
          </div>
        )}
        {(a.status === "booked" || a.status === "checked_in") && (
          <div>
            <Modal
              trigger={t("cancelAppointment")}
              triggerVariant="danger"
              title={t("cancelTitle", { name })}
              description={`${doctorName} · ${formatClinicTime(a.scheduledStart, locale)}`}
              formAction={actions.cancel}
              submitLabel={t("cancelAppointment")}
              submitTone="danger"
            >
              <input type="hidden" name="appointmentId" value={a.id} />
              <p className="mb-3 text-sm text-text-muted">{t("cancelBody")}</p>
              <FormField label={t("cancelReasonLabel")}>
                <input type="text" name="reason" maxLength={300} className={inputClasses} />
              </FormField>
            </Modal>
          </div>
        )}
      </div>
      <Link href={recordHref} className="mt-4 inline-flex text-xs font-semibold text-primary-700 hover:text-primary-800">
        {t("openRecord")}
      </Link>
    </Card>
  );
}

function RequestButtons({
  t,
  id,
  name,
  accept,
  decline,
  returnTo,
}: {
  t: T;
  id: string;
  name: string;
  accept: (formData: FormData) => Promise<void>;
  decline: Parameters<typeof RescheduleModal>[0]["action"];
  returnTo: string;
}) {
  return (
    <>
      <div>
        <Modal
          trigger={t("decline")}
          triggerVariant="secondary"
          title={t("declineTitle", { name })}
          description={t("declineHint")}
          formAction={decline}
          submitLabel={t("decline")}
          submitTone="danger"
        >
          <input type="hidden" name="appointmentId" value={id} />
          <FormField label={t("declineReasonLabel")}>
            <textarea name="reason" rows={3} maxLength={300} placeholder={t("declineReasonPlaceholder")} className={inputClasses} />
          </FormField>
        </Modal>
      </div>
      <form action={accept}>
        <input type="hidden" name="appointmentId" value={id} />
        <input type="hidden" name="returnTo" value={returnTo} />
        <SubmitButton className={primaryButtonClasses}>{t("accept")}</SubmitButton>
      </form>
    </>
  );
}

function RequestsCard({
  t,
  locale,
  requests,
  accept,
  decline,
  returnTo,
  anyApproval,
}: {
  t: T;
  locale: string;
  requests: AppointmentRequest[];
  accept: (formData: FormData) => Promise<void>;
  decline: Parameters<typeof RescheduleModal>[0]["action"];
  returnTo: string;
  anyApproval: boolean;
}) {
  return (
    <Card padding="md">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-base font-bold text-text">{t("pendingRequests")}</h2>
        {requests.length > 0 && <Badge tone="orange">{requests.length}</Badge>}
      </div>
      {requests.length === 0 ? (
        <div className="flex flex-col items-center gap-1 py-4 text-center">
          <Inbox aria-hidden className="size-6 text-text-faint" />
          <p className="text-sm text-text-muted">{t("noRequests")}</p>
          {!anyApproval && <p className="text-xs text-text-faint">{t("noRequestsHint")}</p>}
        </div>
      ) : (
        <ul className="flex flex-col gap-3">
          {requests.map((r) => (
            <li key={r.id} className="rounded-lg border border-border p-3">
              <div className="flex items-start justify-between gap-2">
                <b className="text-sm font-bold text-text">{r.patientFullName}</b>
                <span className="text-xs text-text-faint">{r.mrn}</span>
              </div>
              <p className="mt-1 flex items-center gap-1.5 text-xs text-text-muted">
                <CalendarDays aria-hidden className="size-3.5" />
                {new Date(r.scheduledStart).toLocaleString(intlLocale(locale), {
                  timeZone: "Asia/Karachi",
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                  hour: "numeric",
                  minute: "2-digit",
                })}
                {" · "}
                {r.practitionerFullName}
              </p>
              {r.reason && <p className="mt-1.5 text-sm text-text">{r.reason}</p>}
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                <RequestButtons t={t} id={r.id} name={r.patientFullName} accept={accept} decline={decline} returnTo={returnTo} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
