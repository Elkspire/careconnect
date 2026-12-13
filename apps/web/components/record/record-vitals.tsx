import { VITAL_MEASURES, type VitalTargets } from "@careconnect/validation";
import { Activity, ArrowDown, ArrowUp } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import type { TimelineReading } from "@/lib/api/clinic";
import { formatClinicDay, formatClinicTime } from "@/lib/format-time";
import {
  bloodPressure,
  bloodPressureFlag,
  flagOf,
  MEASURE_UNIT,
  valueOf,
  type Ranges,
  type ReadingFlag,
  type VitalMeasure,
  type VitalTarget,
} from "@/lib/readings";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableScroll, Tbody, Td, Th, Thead, Tr } from "@/components/ui/table";
import { VitalChart, type ChartPoint } from "./vital-chart";

const FLAG_TONE: Record<ReadingFlag, BadgeTone> = { high: "red", low: "orange", normal: "green" };

/** The history table's columns after the date; blood pressure is one. */
const COLUMNS = ["bloodPressure", "pulse", "glucose", "spo2", "temperature", "weight"] as const;

/**
 * The record's Vitals tab: a trend chart per measure with its target band,
 * then every reading in a table. Targets are the patient's own where set,
 * otherwise the usual ones (for a child, only temperature and oxygen).
 */
export async function RecordVitals({
  locale,
  readings,
  ranges,
  own,
  editTargets,
}: {
  locale: string;
  /** Newest first. */
  readings: TimelineReading[];
  ranges: Ranges;
  own: VitalTargets;
  editTargets: ReactNode;
}) {
  const t = await getTranslations("clinic.vitals");
  const oldestFirst = [...readings].reverse();
  const flagLabels = { high: t("flags.high"), low: t("flags.low") };

  const rangeText = (m: VitalMeasure, r: VitalTarget) => {
    const unit = MEASURE_UNIT[m];
    return r.low !== null && r.high !== null
      ? t("between", { low: r.low, high: r.high, unit })
      : r.low !== null
        ? t("atLeast", { low: r.low, unit })
        : t("atMost", { high: r.high ?? "", unit });
  };

  const charts = VITAL_MEASURES.map((m) => {
    const points: ChartPoint[] = oldestFirst.flatMap((r) => {
      const value = valueOf[m](r);
      return value === null ? [] : [{ at: Date.parse(r.at), value, date: formatClinicDay(r.at, locale), flag: flagOf(value, ranges[m]) }];
    });
    return { measure: m, points, range: ranges[m] ?? null };
  });
  const measured = charts.filter((c) => c.points.length > 0);
  const notMeasured = charts.filter((c) => c.points.length === 0).map((c) => t(`measures.${c.measure}`));

  const cell = (value: string | null, flag: ReadingFlag | null) => {
    if (value === null) return <span className="text-text-faint">—</span>;
    const out = flag === "high" || flag === "low";
    const Arrow = flag === "high" ? ArrowUp : ArrowDown;
    return (
      <span dir="ltr" className={out ? "inline-flex items-center gap-0.5 font-semibold text-danger-fg" : undefined}>
        {value}
        {out && (
          <>
            <Arrow aria-hidden className="size-3.5" />
            <span className="sr-only">{flagLabels[flag]}</span>
          </>
        )}
      </span>
    );
  };
  const valueCell = (r: TimelineReading, column: (typeof COLUMNS)[number]) => {
    if (column === "bloodPressure") return cell(bloodPressure(r), bloodPressureFlag(ranges, r));
    const value = valueOf[column](r);
    return cell(value === null ? null : String(value), flagOf(value, ranges[column]));
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-base font-bold text-text">{t("trends")}</h2>
        {editTargets}
      </div>

      {readings.length === 0 ? (
        <Card>
          <EmptyState icon={Activity} title={t("noReadings")} description={t("noReadingsHint")} />
        </Card>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            {measured.map(({ measure, points, range }) => {
              const latest = points[points.length - 1]!;
              const name = t(`measures.${measure}`);
              return (
                <Card as="section" key={measure} className="flex flex-col gap-3">
                  <div data-chart={measure} className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-text rtl:leading-loose">{name}</h3>
                      <p className="mt-0.5 text-xs text-text-muted rtl:leading-loose">
                        {range ? (
                          <>
                            {t("target")} <bdi dir="ltr">{rangeText(measure, range)}</bdi>
                            {" · "}
                            {own[measure] ? t("ownTarget") : t("usualTarget")}
                          </>
                        ) : (
                          t("noTarget")
                        )}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <p dir="ltr" className="font-display text-lg font-bold text-text">
                        {latest.value} <span className="text-xs font-medium text-text-muted">{MEASURE_UNIT[measure]}</span>
                      </p>
                      {latest.flag && <Badge tone={FLAG_TONE[latest.flag]}>{t(`flags.${latest.flag}`)}</Badge>}
                    </div>
                  </div>
                  <VitalChart
                    label={t("chartLabel", {
                      measure: name,
                      count: points.length,
                      first: points[0]!.date,
                      last: latest.date,
                      latest: `${latest.value} ${MEASURE_UNIT[measure]}`,
                    })}
                    points={points}
                    target={range}
                    unit={MEASURE_UNIT[measure]}
                    flagLabels={flagLabels}
                  />
                </Card>
              );
            })}
          </div>
          {notMeasured.length > 0 && (
            <p className="text-sm text-text-muted">{t("notMeasured", { measures: new Intl.ListFormat(locale, { type: "conjunction" }).format(notMeasured) })}</p>
          )}

          <section className="flex flex-col gap-3">
            <h2 className="text-base font-bold text-text">{t("history")}</h2>
            <TableScroll>
              <Table>
                <Thead>
                  <Tr>
                    <Th>{t("columns.date")}</Th>
                    {COLUMNS.map((c) => (
                      <Th key={c}>
                        {t(`columns.${c}`)}{" "}
                        <span className="font-normal" dir="ltr">
                          ({c === "bloodPressure" ? "mmHg" : MEASURE_UNIT[c]})
                        </span>
                      </Th>
                    ))}
                    <Th>{t("columns.recordedBy")}</Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {readings.map((r) => (
                    <Tr key={r.appointmentId}>
                      <Td>
                        <span className="whitespace-nowrap">{formatClinicDay(r.at, locale)}</span>
                        <span className="block text-xs text-text-muted">{formatClinicTime(r.at, locale)}</span>
                      </Td>
                      {COLUMNS.map((c) => (
                        <Td key={c}>{valueCell(r, c)}</Td>
                      ))}
                      <Td>{r.recordedByName ?? <span className="text-text-faint">—</span>}</Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </TableScroll>
          </section>
        </>
      )}
    </div>
  );
}
