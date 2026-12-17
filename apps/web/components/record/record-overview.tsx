import { Activity, Droplet, HeartPulse, Pill, Thermometer, Weight, Wind, type LucideIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { Link } from "@/i18n/navigation";
import type { PatientTimeline, TimelineReading } from "@/lib/api/clinic";
import type { MedicalSummary } from "@/lib/api/medical-summary";
import { formatClinicDay } from "@/lib/format-time";
import { daysSince, isStaleVitals, isUpcoming } from "@/lib/patient-display";
import {
  bloodPressure,
  bloodPressureFlag,
  flagOf,
  MEASURE_UNIT,
  valueOf,
  type Ranges,
  type ReadingFlag,
  type VitalMeasure,
} from "@/lib/readings";
import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { KIND_ICON } from "./timeline-kinds";
import type { TimelineItem } from "./timeline-items";

const FLAG_TONE: Record<ReadingFlag, BadgeTone> = { high: "red", low: "orange", normal: "green" };
const RECENT = 4;

type ReadingKey = "bloodPressure" | "pulse" | "glucose" | "spo2" | "temperature" | "weight";

/** The record's first tab: latest readings, what happened last, medicines, history and family. */
export async function RecordOverview({
  locale,
  timeline,
  summary,
  items,
  ranges,
  timelineHref,
  family,
  tasks,
  editSummary,
}: {
  locale: string;
  /** Null for staff who can't see clinical records. */
  timeline: PatientTimeline | null;
  summary: MedicalSummary | null;
  items: TimelineItem[];
  /** What each reading is judged by (lib/readings). */
  ranges: Ranges;
  timelineHref: string;
  family: Array<{ name: string; note: string; href: string }>;
  /** The tasks card, for staff who can see clinical records. */
  tasks: ReactNode;
  /** The "Edit medical summary" link, for staff who may. */
  editSummary: ReactNode;
}) {
  const t = await getTranslations("clinic.record");
  const tVault = await getTranslations("vault");
  const recent = items.filter((i) => !i.didNotHappen && !isUpcoming(i.at)).slice(0, RECENT);
  const readings = timeline?.readings ?? [];
  const lastReading = readings[0]?.at ?? null;

  // Each measure from the latest visit that took it, not just the latest visit.
  const latest = (has: (r: TimelineReading) => boolean) => readings.find(has);
  const bp = latest((r) => bloodPressure(r) !== null);
  const one = (key: Exclude<ReadingKey, "bloodPressure">, measure: VitalMeasure, icon: LucideIcon) => {
    const reading = latest((r) => valueOf[measure](r) !== null);
    const value = reading ? valueOf[measure](reading) : null;
    return { key, icon, reading, value: value?.toString(), unit: MEASURE_UNIT[measure], flag: flagOf(value, ranges[measure]) };
  };
  const cards: Array<{
    key: ReadingKey;
    icon: LucideIcon;
    reading?: TimelineReading;
    value?: string | null;
    unit: string;
    flag?: ReadingFlag | null;
  }> = [
    {
      key: "bloodPressure",
      icon: Activity,
      reading: bp,
      value: bp && bloodPressure(bp),
      unit: "mmHg",
      flag: bp && bloodPressureFlag(ranges, bp),
    },
    one("pulse", "pulse", HeartPulse),
    one("glucose", "glucose", Droplet),
    one("spo2", "spo2", Wind),
    one("temperature", "temperature", Thermometer),
    one("weight", "weight", Weight),
  ];

  const list = (label: string, values: string[] | undefined) => (
    <div>
      <dt className="text-xs font-semibold text-text-muted rtl:leading-loose">{label}</dt>
      <dd className="mt-0.5 text-sm break-words text-text">
        {values?.length
          ? values.map((v, i) => (
              <span key={i}>
                {i > 0 && " · "}
                <bdi dir="auto">{v}</bdi>
              </span>
            ))
          : t("noneOnFile")}
      </dd>
    </div>
  );
  const section = (title: string, children: ReactNode, action?: ReactNode) => (
    <Card as="section">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-base font-bold text-text">{title}</h2>
        {action}
      </div>
      {children}
    </Card>
  );

  return (
    <div className="flex flex-col gap-5">
      {timeline && (
        <>
          {lastReading && isStaleVitals({ vitalsRecordedAt: lastReading }) && (
            <Alert tone="info" title={t("staleReadings", { days: daysSince(lastReading) })} />
          )}
          <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-4">
            {cards.map(({ key, icon: Icon, reading, value, unit, flag }) => (
              <div key={key} data-reading={key} className="rounded-lg border border-border bg-surface p-4 shadow-sm">
                <dt className="flex min-h-6 items-center justify-between gap-2 text-xs font-semibold text-text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <Icon aria-hidden className="size-4" />
                    {t(`readings.${key}`)}
                  </span>
                  {flag && <Badge tone={FLAG_TONE[flag]}>{t(`flags.${flag}`)}</Badge>}
                </dt>
                <dd>
                  {reading ? (
                    <>
                      <p dir="ltr" className="mt-1 font-display text-[26px] leading-tight font-bold text-text rtl:text-end">
                        {value} <span className="text-sm font-medium text-text-muted">{unit}</span>
                      </p>
                      <p className="mt-1 text-xs text-text-muted">
                        {formatClinicDay(reading.at, locale)}
                        {reading.recordedByName && ` · ${reading.recordedByName}`}
                      </p>
                    </>
                  ) : (
                    <p className="mt-2 text-sm text-text-muted">{t("notMeasured")}</p>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}

      <div className="grid items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
        {tasks}
        {section(
          t("recentHeading"),
          recent.length === 0 ? (
            <p className="text-sm text-text-muted">{t("timelineEmpty")}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {recent.map((item) => {
                const { icon: Icon, square } = KIND_ICON[item.kind];
                return (
                  <li key={item.key} className="flex items-start gap-3">
                    <span className={`inline-flex size-9 shrink-0 items-center justify-center rounded-md ${square}`}>
                      <Icon aria-hidden className="size-4.5" />
                    </span>
                    <div className="min-w-0">
                      <p className="line-clamp-2 text-sm font-semibold break-words text-text">{item.title}</p>
                      <p className="text-xs text-text-muted">
                        {t(`kinds.${item.kind}`)} · {item.date}
                      </p>
                      {item.lines[0] && (
                        <p dir="auto" className="line-clamp-1 text-xs text-text-muted rtl:text-right">
                          {item.lines[0]}
                        </p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          ),
          items.length > 0 && (
            <Link href={timelineHref} className="tap-target inline-flex items-center text-sm font-semibold text-primary-700 hover:text-primary-800">
              {t("seeAll")}
            </Link>
          ),
        )}

        {timeline &&
          section(
            tVault("activeMedicationsLabel"),
            summary?.activeMedications.length ? (
              <ul className="flex flex-col gap-3">
                {summary.activeMedications.map((m, i) => (
                  <li key={i} className="flex items-center gap-3 text-sm font-semibold text-text">
                    <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-md bg-primary-50 text-primary-900">
                      <Pill aria-hidden className="size-4.5" />
                    </span>
                    <span className="min-w-0 break-words">{m}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-text-muted">{t("noneOnFile")}</p>
            ),
          )}

        {timeline &&
          section(
            t("historyHeading"),
            <>
              <dl className="flex flex-col gap-3">
                {list(tVault("chronicConditionsLabel"), summary?.chronicConditions)}
                {list(tVault("allergiesLabel"), summary?.allergies)}
                {list(tVault("bloodGroupLabel"), summary?.bloodGroup ? [summary.bloodGroup] : undefined)}
              </dl>
              {editSummary}
            </>,
          )}

        {family.length > 0 &&
          section(
            t("familyHeading"),
            <ul className="flex flex-col">
              {family.map((f) => (
                <li key={f.href}>
                  <Link href={f.href} className="tap-target flex flex-wrap items-center gap-x-2 py-1 text-sm font-semibold text-primary-700 hover:text-primary-800">
                    {f.name}
                    <span className="font-normal text-text-muted">{f.note}</span>
                  </Link>
                </li>
              ))}
            </ul>,
          )}
      </div>
    </div>
  );
}
