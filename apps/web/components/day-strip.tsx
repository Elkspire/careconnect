import { ChevronLeft, ChevronRight } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { intlLocale } from "@/i18n/routing";
import type { DayAvailability } from "@/lib/api/booking";
import { addDays } from "@/lib/add-days";

/**
 * A week to pick a day from, each with how many times are open. A day with
 * none can still be picked: that's where the waitlist is.
 */
export async function DayStrip({
  days,
  selected,
  hasEarlier,
  basePath,
  keep,
}: {
  /** Seven days in order. */
  days: DayAvailability[];
  selected: string;
  /** False in the week that starts today. */
  hasEarlier: boolean;
  basePath: string;
  /** Other query parameters to keep, like the visit type. */
  keep: Record<string, string>;
}) {
  const [t, locale] = await Promise.all([getTranslations("patient.dayStrip"), getLocale()]);
  const href = (query: Record<string, string>) => `${basePath}?${new URLSearchParams({ ...query, ...keep })}`;
  // A date without a time: read and shown as UTC, so it can't slip a day.
  const format = (date: string, options: Intl.DateTimeFormatOptions) =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString(intlLocale(locale), { timeZone: "UTC", ...options });
  const first = days[0]!.date;
  const last = days.at(-1)!.date;
  const arrow =
    "tap-target inline-flex size-9 items-center justify-center rounded-md border border-border bg-surface text-text transition hover:border-primary-500 hover:text-primary-700";
  const dayMonth = { day: "numeric", month: "short" } as const;

  return (
    <nav aria-label={t("label")} data-day-strip="">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-text">
          {format(first, dayMonth)} – {format(last, dayMonth)}
        </span>
        <span className="flex gap-2">
          {hasEarlier && (
            <Link href={href({ week: addDays(first, -7) })} replace scroll={false} aria-label={t("earlier")} className={arrow}>
              <ChevronLeft aria-hidden className="size-4 rtl:rotate-180" />
            </Link>
          )}
          <Link href={href({ week: addDays(first, 7) })} replace scroll={false} aria-label={t("later")} className={arrow}>
            <ChevronRight aria-hidden className="size-4 rtl:rotate-180" />
          </Link>
        </span>
      </div>
      <ol className="grid grid-cols-7 gap-1 sm:gap-2">
        {days.map(({ date, slots }) => {
          const chosen = date === selected;
          const open = slots.length > 0;
          return (
            <li key={date}>
              <Link
                href={href({ date })}
                replace
                scroll={false}
                aria-current={chosen ? "date" : undefined}
                aria-label={`${format(date, { weekday: "long", day: "numeric", month: "long" })}, ${t("open", { count: slots.length })}`}
                data-date={date}
                data-open={slots.length}
                className={`tap-target !min-w-0 flex h-full flex-col items-center rounded-md border px-0.5 py-2 text-center no-underline transition ${
                  chosen
                    ? "border-primary-700 bg-primary-700 text-text-on-primary"
                    : open
                      ? "border-border bg-surface text-text hover:border-primary-500 hover:bg-primary-50"
                      : "border-border bg-surface-muted text-text-muted hover:border-primary-500"
                }`}
              >
                <span className="text-[11px] font-medium">{format(date, { weekday: "short" })}</span>
                <span className="text-lg font-bold">{format(date, { day: "numeric" })}</span>
                <span className={`text-[11px] font-semibold ${chosen ? "" : open ? "text-success-fg" : ""}`}>
                  {open ? (
                    <>
                      {slots.length}
                      <span className="hidden sm:inline"> {t("openWord")}</span>
                    </>
                  ) : (
                    "–"
                  )}
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
