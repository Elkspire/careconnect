import type { PainSite } from "@careconnect/shared-types";
import type { PainPoint } from "@careconnect/validation";
import type { useTranslations } from "next-intl";
import type { BadgeTone } from "@/components/ui/badge";

type T = ReturnType<typeof useTranslations<"visitNote.pain">>;

export const PAIN_VIEWS = ["front", "back"] as const;
export type PainView = (typeof PAIN_VIEWS)[number];

/** The drawing's size; places are in the same units. */
export const BODY = { width: 160, height: 440 };

interface Spot {
  site: PainSite;
  view: PainView;
  x: number;
  y: number;
}

/** Facing us, the patient's right is on our left; from behind, it's on our right. */
const pair = (view: PainView, part: string, x: number, y: number): Spot[] => [
  { site: `${view === "front" ? "right" : "left"}_${part}` as PainSite, view, x, y },
  { site: `${view === "front" ? "left" : "right"}_${part}` as PainSite, view, x: BODY.width - x, y },
];
const middle = (view: PainView, site: PainSite, y: number): Spot => ({ site, view, x: BODY.width / 2, y });

export const PAIN_SPOTS: Spot[] = [
  middle("front", "head", 18),
  middle("front", "face", 50),
  middle("front", "chest", 112),
  middle("front", "upper_abdomen", 154),
  middle("front", "lower_abdomen", 194),
  ...pair("front", "shoulder", 43, 92),
  ...pair("front", "upper_arm", 31, 125),
  ...pair("front", "elbow", 25, 157),
  ...pair("front", "forearm", 19, 189),
  ...pair("front", "hand", 14, 224),
  ...pair("front", "hip", 51, 216),
  ...pair("front", "thigh", 59, 268),
  ...pair("front", "knee", 59, 322),
  ...pair("front", "shin", 59, 370),
  ...pair("front", "foot", 56, 418),
  middle("back", "back_of_head", 34),
  middle("back", "neck", 72),
  middle("back", "upper_back", 130),
  middle("back", "lower_back", 190),
  ...pair("back", "shoulder_blade", 53, 106),
  ...pair("back", "buttock", 58, 222),
  ...pair("back", "back_of_thigh", 59, 276),
  ...pair("back", "calf", 59, 356),
  ...pair("back", "heel", 56, 418),
];

/** Which list a place is shown in. */
export const painSide = (site: PainSite) =>
  site.startsWith("right_") ? "right" : site.startsWith("left_") ? "left" : "middle";

/** As in the prototype: 1 to 3 mild, 4 to 6 moderate, 7 and up severe. */
export const painSeverity = (score: number) =>
  score === 0 ? "none" : score <= 3 ? "mild" : score <= 6 ? "moderate" : "severe";
export type PainSeverity = ReturnType<typeof painSeverity>;
export const PAIN_TONE: Record<PainSeverity, BadgeTone> = {
  none: "gray",
  mild: "green",
  moderate: "orange",
  severe: "red",
};

/** "Right knee 6/10 (Aching, Swelling), Head 3/10", or "" for none. */
export function painText(t: T, points: PainPoint[] | null, separator: string): string {
  return (points ?? [])
    .map((p) => {
      const types = p.types.map((x) => t(`type.${x}`)).join(separator);
      return `${t(`site.${p.site}`)} ${t("outOf", { score: p.score })}${types && ` (${types})`}`;
    })
    .join(separator);
}
