import type { VisitHistory } from "@careconnect/validation";
import type { getTranslations } from "next-intl/server";

/** "Headache, Tingling feet · Gradual onset · Morning", or "" if nothing was picked. `t` is for "visitNote". */
export function historyText(
  t: Awaited<ReturnType<typeof getTranslations<"visitNote">>>,
  history: VisitHistory | null,
): string {
  if (!history) return "";
  const comma = t("listSeparator");
  return [
    history.symptoms.map((s) => t(`symptom.${s}`)).join(comma),
    history.onset && t(`onsetOption.${history.onset}`),
    history.timing.map((o) => t(`timingOption.${o}`)).join(comma),
  ]
    .filter(Boolean)
    .join(" · ");
}
