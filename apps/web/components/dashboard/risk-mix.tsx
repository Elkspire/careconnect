import { getTranslations } from "next-intl/server";
import { Card } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";
import { intlLocale } from "@/i18n/routing";
import type { Dashboard } from "@/lib/api/clinic";

/** Most watched first. Each is also named and counted beside the ring, never by colour alone. */
const SLICES = [
  { key: "high", color: "var(--color-danger-fg)" },
  { key: "medium", color: "#f79009" },
  { key: "low", color: "var(--color-primary-600)" },
  { key: "none", color: "var(--color-border-strong)" },
] as const;

const SIZE = 150;
const STROKE = 26;
const RADIUS = (SIZE - STROKE) / 2;
const LENGTH = 2 * Math.PI * RADIUS;
/** The space between two slices. */
const GAP = 2;

/** How closely the practice watches its active patients, by the acuity set on each. */
export async function RiskMix({
  patients,
  clinicSlug,
  locale,
}: {
  patients: NonNullable<Dashboard["patients"]>;
  clinicSlug: string;
  locale: string;
}) {
  const [t, tCare] = await Promise.all([getTranslations("clinic.dashboard"), getTranslations("clinic.patientCare")]);
  const { active: total, risk } = patients;
  const number = (n: number) => n.toLocaleString(intlLocale(locale));
  const label = (key: (typeof SLICES)[number]["key"]) => (key === "none" ? t("riskNone") : tCare(`acuity.${key}`));
  const percent = (n: number) => {
    const share = (n / total) * 100;
    return share > 0 && share < 1 ? "<1%" : `${Math.round(share)}%`;
  };
  const shown = SLICES.filter((s) => risk[s.key] > 0);
  const arcs = shown.map((slice, i) => ({
    ...slice,
    start: (shown.slice(0, i).reduce((sum, s) => sum + risk[s.key], 0) / total) * LENGTH,
    length: (risk[slice.key] / total) * LENGTH,
  }));

  return (
    <Card as="section" className="h-full">
      <h2 className="text-base font-bold text-text">{t("widgets.risk")}</h2>
      <p className="mb-4 text-xs text-text-muted rtl:leading-loose">{t("riskPrompt")}</p>
      {total === 0 ? (
        <p className="rounded-lg bg-surface-muted py-6 text-center text-sm text-text-muted">{t("riskEmpty")}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-8 gap-y-5">
          <div className="relative mx-auto shrink-0 sm:mx-0" style={{ width: SIZE, height: SIZE }}>
            {/* The list beside it says the same in words. */}
            <svg aria-hidden viewBox={`0 0 ${SIZE} ${SIZE}`} className="size-full -rotate-90">
              {arcs.map((arc) => (
                <circle
                  key={arc.key}
                  cx={SIZE / 2}
                  cy={SIZE / 2}
                  r={RADIUS}
                  fill="none"
                  stroke={arc.color}
                  strokeWidth={STROKE}
                  strokeDasharray={`${Math.max(1, arc.length - (arcs.length > 1 ? GAP : 0))} ${LENGTH}`}
                  strokeDashoffset={-arc.start}
                >
                  <title>{`${label(arc.key)}: ${number(risk[arc.key])} (${percent(risk[arc.key])})`}</title>
                </circle>
              ))}
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center leading-tight">
              <b className="font-display text-[22px] text-text">{number(total)}</b>
              <span className="text-xs text-text-muted">{t("riskPatients", { count: total })}</span>
            </div>
          </div>
          <ul className="min-w-48 max-w-sm flex-1">
            {SLICES.map(({ key, color }) => {
              const row = (
                <>
                  <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />
                  <span className="flex-1">{label(key)}</span>
                  <b className="font-semibold tabular-nums">{number(risk[key])}</b>
                  <span dir="ltr" className="w-10 text-right text-text-muted tabular-nums">
                    {percent(risk[key])}
                  </span>
                </>
              );
              const classes = "flex min-h-9 items-center gap-2 text-sm text-text";
              return (
                <li key={key} data-risk={`${key}:${risk[key]}`}>
                  {key === "none" ? (
                    <span className={classes}>{row}</span>
                  ) : (
                    <Link
                      href={`/clinic/${clinicSlug}/patients?acuity=${key}`}
                      className={`${classes} no-underline transition hover:text-primary-700`}
                    >
                      {row}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Card>
  );
}
