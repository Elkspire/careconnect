"use client";

import { CALL_VISIT_TYPES, type VisitStage } from "@careconnect/shared-types";
import { Video } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";
import type { TodayAppointment } from "@/lib/api/clinic";
import { formatClinicTime } from "@/lib/format-time";
import { recordPath } from "@/lib/record-path";
import { isWaiting } from "@/lib/waiting-now";

const FILTERS = ["all", "waiting", "upcoming", "video"] as const;
type Filter = (typeof FILTERS)[number];

const MATCHES: Record<Filter, (a: TodayAppointment) => boolean> = {
  all: () => true,
  waiting: isWaiting,
  upcoming: (a) => a.status === "booked",
  video: (a) => a.visitType === "video",
};

const STAGE_TONE: Record<VisitStage, BadgeTone> = {
  waiting: "orange",
  vitals: "orange",
  ready: "orange",
  with_doctor: "purple",
  billing: "teal",
};

/** Today's visits at a glance, by time. Moving patients along is the Today page's job. */
export function QueueWidget({
  appointments,
  clinicSlug,
  meId,
}: {
  appointments: TodayAppointment[];
  clinicSlug: string;
  /** The signed-in user: their own video and audio visits get a Join button. */
  meId: string;
}) {
  const t = useTranslations("clinic");
  const tVisit = useTranslations("visitTypes");
  const locale = useLocale();
  const [filter, setFilter] = useState<Filter>("all");
  const rows = appointments.filter(MATCHES[filter]);

  const status = (a: TodayAppointment): { tone: BadgeTone; label: string } =>
    a.status === "completed"
      ? { tone: "gray", label: t("queue.done") }
      : a.visitStage
        ? { tone: STAGE_TONE[a.visitStage], label: t(`queue.stages.${a.visitStage}`) }
        : { tone: "blue", label: t("dashboard.filters.upcoming") };

  return (
    <Card as="section" className="flex h-full flex-col">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold text-text">{t("dashboard.widgets.queue")}</h2>
        <Link
          href={`/clinic/${clinicSlug}/today`}
          className="text-sm font-semibold text-primary-700 hover:text-primary-800"
        >
          {t("dashboard.openToday")}
        </Link>
      </div>
      <div role="group" aria-label={t("dashboard.filterLabel")} className="mb-3 flex flex-wrap gap-1.5">
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
            className={`min-h-9 rounded-full border px-3 text-xs font-semibold transition ${
              filter === f
                ? "border-primary-600 bg-primary-50 text-primary-900"
                : "border-border bg-surface text-text-muted hover:border-primary-500"
            }`}
          >
            {t(`dashboard.filters.${f}`)} {appointments.filter(MATCHES[f]).length}
          </button>
        ))}
      </div>
      {rows.length === 0 ? (
        <p className="rounded-lg bg-surface-muted py-6 text-center text-sm text-text-muted">
          {t(filter === "all" ? "noAppointmentsToday" : "dashboard.noneMatch")}
        </p>
      ) : (
        <ul className="max-h-96 divide-y divide-border overflow-y-auto">
          {rows.map((a) => {
            const { tone, label } = status(a);
            return (
              <li
                key={a.appointmentId}
                data-visit={a.patientFullName}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5"
              >
                <span dir="ltr" className="w-[4.5rem] shrink-0 text-sm font-semibold text-text rtl:text-right">
                  {formatClinicTime(a.scheduledStart, locale)}
                </span>
                <span className="min-w-0 flex-1 basis-36">
                  <Link
                    href={recordPath(clinicSlug, a)}
                    className="block truncate text-sm font-semibold text-text hover:text-primary-700"
                  >
                    <bdi>{a.patientFullName}</bdi>
                  </Link>
                  <span className="block truncate text-xs text-text-muted rtl:leading-loose">
                    <bdi>{[a.reason, a.practitionerFullName].filter(Boolean).join(" · ")}</bdi>
                  </span>
                </span>
                <span className="flex flex-wrap gap-1.5">
                  <Badge tone={a.visitType === "video" ? "purple" : "teal"}>{tVisit(a.visitType)}</Badge>
                  <Badge tone={tone} dot>
                    {label}
                  </Badge>
                </span>
                {a.practitionerId === meId &&
                  (CALL_VISIT_TYPES as readonly string[]).includes(a.visitType) &&
                  (a.status === "booked" || a.status === "checked_in") && (
                    <Link
                      href={`/clinic/${clinicSlug}/call/${a.appointmentId}`}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-primary-700 px-3 text-xs font-semibold text-text-on-primary no-underline transition hover:bg-primary-800"
                    >
                      <Video aria-hidden className="size-3.5" />
                      {t("dashboard.joinCall")}
                    </Link>
                  )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
