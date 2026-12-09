/** What the waiting-room TV is written in (`?lang=` in its link). */
export const TV_LANGUAGES = ["both", "ur", "en"] as const;
export type TvLanguage = (typeof TV_LANGUAGES)[number];

export function tvLanguage(value: unknown): TvLanguage {
  return TV_LANGUAGES.find((l) => l === value) ?? "both";
}
