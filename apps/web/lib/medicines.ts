import type { getTranslations } from "next-intl/server";
import type { BadgeTone } from "@/components/ui/badge";
import type { Adherence } from "@/lib/api/clinic";
import { intlLocale } from "@/i18n/routing";

type T = Awaited<ReturnType<typeof getTranslations<"medicines">>>;

/** At or above: green; at or above the next: orange; below: red. As in the prototype. */
export const ADHERENCE_GOOD = 85;
export const ADHERENCE_FAIR = 70;

export function adherenceBadge(t: T, a: Adherence): { label: string; tone: BadgeTone } {
  if (a.status !== "measured") return { label: t(`adherence.${a.status}`), tone: "gray" };
  return {
    label: t("adherence.measured", { percent: a.percent }),
    tone: a.percent >= ADHERENCE_GOOD ? "green" : a.percent >= ADHERENCE_FAIR ? "orange" : "red",
  };
}

/** Weekday names in the reader's language, 0 = Sunday. 2023-01-01 was a Sunday. */
const weekday = (day: number, locale: string) =>
  new Date(Date.UTC(2023, 0, 1 + day)).toLocaleDateString(intlLocale(locale), { weekday: "short", timeZone: "UTC" });

/** "Twice a day · Every day", "Once a day · Mon, Wed, Fri", "As needed". */
export function scheduleText(
  t: T,
  locale: string,
  m: { frequency: string; timesPerDay: number | null; days: number[] | null },
): string {
  if (m.frequency === "as_needed") return t("frequency.as_needed");
  const times = t("timesPerDay", { count: m.timesPerDay ?? 1 });
  const days =
    m.frequency === "specific_days" && m.days
      ? new Intl.ListFormat(intlLocale(locale), { style: "narrow" }).format(m.days.map((d) => weekday(d, locale)))
      : t("frequency.daily");
  return `${times} · ${days}`;
}

/** What each of a day's doses is called: morning and night for two, and so on. */
const SLOT_NAMES: Record<number, Array<"once" | "morning" | "noon" | "afternoon" | "evening" | "night">> = {
  1: ["once"],
  2: ["morning", "night"],
  3: ["morning", "afternoon", "night"],
  4: ["morning", "noon", "evening", "night"],
};
export const slotName = (t: T, timesPerDay: number, slot: number) =>
  t(`slots.${SLOT_NAMES[timesPerDay]?.[slot - 1] ?? "once"}`);

/** Every weekday, for the "specific days" picker. */
export const weekdays = (locale: string) =>
  Array.from({ length: 7 }, (_, day) => ({ day, label: weekday(day, locale) }));
