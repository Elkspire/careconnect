"use client";

import type { PainSite } from "@careconnect/shared-types";
import { useTranslations } from "next-intl";
import { BODY, PAIN_SPOTS, PAIN_VIEWS, painSeverity, type PainSeverity } from "@/lib/pain";

const DOT: Record<PainSeverity, string> = {
  none: "border-surface bg-neutral-fg text-surface",
  mild: "border-surface bg-success-fg text-surface",
  // Pale with a dark edge: as a dark dot it looked like severe's red.
  moderate: "border-warning-fg bg-warning-bg text-warning-fg",
  severe: "border-surface bg-danger-fg text-surface",
};
const place = (x: number, y: number) => ({
  left: `${(x / BODY.width) * 100}%`,
  top: `${(y / BODY.height) * 100}%`,
});

/** A plain figure, the same from the front and the back. */
function Figure() {
  return (
    <svg viewBox={`0 0 ${BODY.width} ${BODY.height}`} aria-hidden className="size-full fill-border-strong/60">
      <ellipse cx="80" cy="35" rx="27" ry="31" />
      <rect x="68" y="58" width="24" height="26" />
      <path d="M62 78h36c15 0 23 8 23 24v104c0 14-6 22-18 22H57c-12 0-18-8-18-22V102c0-16 8-24 23-24z" />
      <g strokeLinecap="round" className="stroke-border-strong/60" strokeWidth="20" fill="none">
        <path d="M37 96 15 224" />
        <path d="M123 96l22 128" />
      </g>
      <rect x="42" y="214" width="34" height="202" rx="14" />
      <rect x="84" y="214" width="34" height="202" rx="14" />
      <rect x="34" y="406" width="42" height="22" rx="10" />
      <rect x="84" y="406" width="42" height="22" rx="10" />
    </svg>
  );
}

/**
 * The body from the front and the back, with each painful place's score on
 * it. With `onSelect`, every place is a button; without, it's a picture.
 * Never mirrored on Urdu pages: the patient's right stays where it is.
 */
export function BodyMap({
  scores,
  selected,
  onSelect,
}: {
  /** Each marked place's score. */
  scores: Partial<Record<PainSite, number>>;
  selected?: PainSite | null;
  onSelect?: (site: PainSite) => void;
}) {
  const t = useTranslations("visitNote.pain");
  return (
    <div dir="ltr" className="mx-auto grid w-full max-w-[26rem] grid-cols-2 gap-4">
      {PAIN_VIEWS.map((view) => (
        <div key={view} role="group" aria-label={t(view)} data-view={view}>
          <p className="mb-1 flex items-center justify-between text-xs text-text-muted">
            <span aria-hidden>{t(view === "front" ? "rightShort" : "leftShort")}</span>
            <span className="font-semibold">{t(view)}</span>
            <span aria-hidden>{t(view === "front" ? "leftShort" : "rightShort")}</span>
          </p>
          <div className="relative mx-auto aspect-[160/440] w-full max-w-[176px]">
            <Figure />
            {PAIN_SPOTS.filter((s) => s.view === view).map(({ site, x, y }) => {
              const score = scores[site];
              const name = t(`site.${site}`);
              const label = score === undefined ? name : t("marked", { site: name, score });
              const dot =
                score === undefined ? (
                  <span className="size-2.5 rounded-full border-2 border-text-muted bg-surface transition group-hover:border-primary-700 group-hover:bg-primary-100" />
                ) : (
                  <span
                    className={`flex size-6 items-center justify-center rounded-full border-2 text-[0.6875rem] leading-none font-bold shadow-sm ${DOT[painSeverity(score)]}`}
                  >
                    {score}
                  </span>
                );
              const at = "absolute flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full";
              if (!onSelect) {
                return score === undefined ? null : (
                  <span key={site} role="img" aria-label={label} title={label} className={at} style={place(x, y)}>
                    {dot}
                  </span>
                );
              }
              return (
                <button
                  key={site}
                  type="button"
                  data-site={site}
                  aria-label={label}
                  title={label}
                  aria-pressed={selected === site}
                  onClick={() => onSelect(site)}
                  style={place(x, y)}
                  className={`${at} group ${selected === site ? "ring-3 ring-primary-600" : ""}`}
                >
                  {dot}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/** What the colours on the map mean. */
export function PainLegend() {
  const t = useTranslations("visitNote.pain.severity");
  return (
    <ul className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-text">
      {(["severe", "moderate", "mild"] as const).map((s) => (
        <li key={s} className="inline-flex items-center gap-1.5">
          <span aria-hidden className={`size-3 rounded-full border ${DOT[s]}`} />
          {t(s)}
        </li>
      ))}
    </ul>
  );
}
