import type { VisitType } from "@careconnect/shared-types";

/**
 * Who can book a sitting on the Working hours form: any visit type, or
 * only some ("Sat 10-2, video only"). Each option is one select value.
 */
export const SITTING_OPTIONS = [
  { key: "any", label: "sittingAny", visitTypes: undefined },
  { key: "in_clinic", label: "sittingInClinic", visitTypes: ["in_clinic"] },
  { key: "online", label: "sittingOnline", visitTypes: ["video", "audio"] },
  { key: "home", label: "sittingHome", visitTypes: ["home"] },
] as const satisfies ReadonlyArray<{
  key: string;
  label: string;
  visitTypes: readonly VisitType[] | undefined;
}>;

export type SittingOptionKey = (typeof SITTING_OPTIONS)[number]["key"];

/** The option a saved sitting's visit types match; anything else reads as "any". */
export function sittingOption(visitTypes: readonly VisitType[] | undefined): SittingOptionKey {
  if (!visitTypes) return "any";
  const saved = [...visitTypes].sort().join(",");
  return (
    SITTING_OPTIONS.find((o) => o.visitTypes && [...o.visitTypes].sort().join(",") === saved)
      ?.key ?? "any"
  );
}

/** The visit types for a submitted option; undefined for any. */
export function sittingVisitTypes(key: string): VisitType[] | undefined {
  const option = SITTING_OPTIONS.find((o) => o.key === key);
  return option?.visitTypes ? [...option.visitTypes] : undefined;
}
