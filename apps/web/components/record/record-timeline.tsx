"use client";

import { History } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { SubmitButton } from "@/components/ui/submit-button";
import { TIMELINE_KINDS, type TimelineItem, type TimelineKind } from "./timeline-items";
import { KIND_ICON } from "./timeline-kinds";

/** Entries shown at first, and added by each "Show older". */
const PAGE = 25;

const linkClasses =
  "tap-target -mb-2 flex w-fit items-center text-sm font-semibold text-primary-700 hover:text-primary-800";

/** Everything on the record, newest first, with a filter for each kind. */
export function RecordTimeline({
  items,
  viewRecord,
}: {
  items: TimelineItem[];
  /** Opens a record's file (form field recordId). */
  viewRecord: (formData: FormData) => Promise<void>;
}) {
  const t = useTranslations("clinic.record");
  const [filter, setFilter] = useState<TimelineKind | "all">("all");
  const [limit, setLimit] = useState(PAGE);
  const matching = filter === "all" ? items : items.filter((i) => i.kind === filter);
  const shown = matching.slice(0, limit);
  const filters = [
    { key: "all" as const, count: items.length },
    ...TIMELINE_KINDS.map((key) => ({ key, count: items.filter((i) => i.kind === key).length })).filter(
      (f) => f.count > 0,
    ),
  ];

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-text">{t("timelineHeading")}</h2>
        {filters.length > 2 && (
          <div role="group" aria-label={t("filterLabel")} className="flex flex-wrap gap-1.5">
            {filters.map((f) => (
              <button
                key={f.key}
                type="button"
                aria-pressed={filter === f.key}
                onClick={() => {
                  setFilter(f.key);
                  setLimit(PAGE);
                }}
                className={`tap-target inline-flex items-center gap-1.5 rounded-full border px-3.5 text-sm font-semibold transition ${
                  filter === f.key
                    ? "border-primary-700 bg-primary-700 text-text-on-primary"
                    : "border-border-strong bg-surface text-text hover:border-primary-500"
                }`}
              >
                {t(`filters.${f.key}`)}
                <span className="text-xs tabular-nums opacity-80">{f.count}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {shown.length === 0 ? (
        <EmptyState icon={History} title={t("timelineEmpty")} />
      ) : (
        <ol className="mt-4">
          {shown.map((item, i) => {
            const { icon: Icon, square, tone } = KIND_ICON[item.kind];
            return (
              <li key={item.key} data-timeline={item.kind} className="flex gap-3 sm:gap-4">
                <div className="hidden w-24 shrink-0 pt-3.5 text-end text-xs text-text-muted sm:block">
                  {item.date}
                  <span className="block">{item.time}</span>
                </div>
                <div className="flex flex-col items-center">
                  <span className={`mt-2 inline-flex size-9 shrink-0 items-center justify-center rounded-md ${square}`}>
                    <Icon aria-hidden className="size-4.5" />
                  </span>
                  {i < shown.length - 1 && <span aria-hidden className="w-0.5 flex-1 bg-border" />}
                </div>
                <div className="mb-3 min-w-0 flex-1 rounded-lg border border-border px-4 py-3">
                  <p className="text-xs text-text-muted sm:hidden">
                    {item.date} · {item.time}
                  </p>
                  <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
                    <p className="min-w-0 font-semibold break-words text-text">{item.title}</p>
                    <span className="flex flex-wrap gap-1.5">
                      {item.badge && <Badge tone={item.badge.tone}>{item.badge.label}</Badge>}
                      <Badge tone={tone}>{t(`kinds.${item.kind}`)}</Badge>
                    </span>
                  </div>
                  {item.lines.map((line, n) => (
                    <p
                      key={n}
                      // Staff write in English or Urdu whatever the page's language.
                      dir="auto"
                      className="mt-1 text-sm break-words whitespace-pre-line text-text-muted rtl:text-right"
                    >
                      {line}
                    </p>
                  ))}
                  {item.by && <p className="mt-1 text-xs text-text-muted">{item.by}</p>}
                  {item.href && (
                    <Link href={item.href.to} className={linkClasses}>
                      {item.href.label}
                    </Link>
                  )}
                  {item.recordId && (
                    <form action={viewRecord}>
                      <input type="hidden" name="recordId" value={item.recordId} />
                      <SubmitButton className={linkClasses}>{t("openFile")}</SubmitButton>
                    </form>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {matching.length > shown.length && (
        <button
          type="button"
          onClick={() => setLimit(limit + PAGE)}
          className="tap-target w-full rounded-md border border-border-strong px-4 text-sm font-semibold text-text hover:border-primary-500"
        >
          {t("showOlder", { count: matching.length - shown.length })}
        </button>
      )}
    </Card>
  );
}
