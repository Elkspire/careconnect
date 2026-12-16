import { PersonStanding } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { BodyMap, PainLegend } from "@/components/notes/body-map";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Link } from "@/i18n/navigation";
import type { PatientTimeline } from "@/lib/api/clinic";
import { formatClinicDay } from "@/lib/format-time";
import { PAIN_TONE, painSeverity, painSide } from "@/lib/pain";

/** Earlier scores shown for each place. */
const EARLIER = 5;

/**
 * The record's Pain map tab: each place's latest score, from the notes of
 * this patient's visits, and its scores before that. It's marked in a
 * visit's note, so it's signed and locked with it.
 */
export async function RecordPain({
  locale,
  clinicSlug,
  notes,
}: {
  locale: string;
  clinicSlug: string;
  notes: PatientTimeline["notes"];
}) {
  const t = await getTranslations("visitNote");
  const marks = notes
    .flatMap((n) =>
      n.painPoints.map((p) => ({ ...p, at: n.visitAt, appointmentId: n.appointmentId, signed: n.signed })),
    )
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const places = [...new Set(marks.map((m) => m.site))].map((site) => {
    const [latest, ...earlier] = marks.filter((m) => m.site === site);
    return { site, latest: latest!, earlier: earlier.slice(0, EARLIER) };
  });
  const score = (n: number) => t("pain.outOf", { score: n });
  const on = (at: string) => t("pain.record.on", { date: formatClinicDay(at, locale) });
  if (places.length === 0) {
    return (
      <Card>
        <EmptyState icon={PersonStanding} title={t("pain.record.empty")} description={t("pain.record.emptyHint")} />
      </Card>
    );
  }

  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Card padding="lg">
        <p className="mb-4 text-xs text-text-muted rtl:leading-loose">{t("pain.record.subtitle")}</p>
        <div className="flex flex-col gap-3">
          <PainLegend />
          <BodyMap scores={Object.fromEntries(places.map((p) => [p.site, p.latest.score]))} />
        </div>
      </Card>
      <div className="flex flex-col gap-5">
        {(["right", "left", "middle"] as const).map((side) => {
          const here = places.filter((p) => painSide(p.site) === side);
          if (here.length === 0) return null;
          return (
            <section key={side} className="flex flex-col gap-3">
              <h2 className="text-base font-bold text-text">{t(`pain.record.${side}`)}</h2>
              {here.map(({ site, latest, earlier }) => {
                const severity = painSeverity(latest.score);
                return (
                  <div key={site} data-pain={site} className="rounded-lg border border-border bg-surface p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-text">{t(`pain.site.${site}`)}</h3>
                      <span className="flex items-center gap-2">
                        {!latest.signed && <Badge tone="orange">{t("draft")}</Badge>}
                        <Badge tone={PAIN_TONE[severity]}>
                          {t(`pain.severity.${severity}`)} · {score(latest.score)}
                        </Badge>
                      </span>
                    </div>
                    {latest.types.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {latest.types.map((type) => (
                          <Badge key={type}>{t(`pain.type.${type}`)}</Badge>
                        ))}
                      </div>
                    )}
                    {latest.note && (
                      <p dir="auto" className="mt-2 text-sm text-text">
                        {latest.note}
                      </p>
                    )}
                    <p className="mt-2 text-xs">
                      <Link
                        href={`/clinic/${clinicSlug}/clinical-notes/${latest.appointmentId}`}
                        className="font-semibold text-primary-700 hover:text-primary-800"
                      >
                        {on(latest.at)}
                      </Link>
                    </p>
                    {earlier.length > 0 && (
                      <p className="mt-1 text-xs text-text-muted">
                        {t("pain.record.earlier", {
                          scores: earlier.map((e) => `${score(e.score)} ${on(e.at)}`).join(" · "),
                        })}
                      </p>
                    )}
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </div>
  );
}
