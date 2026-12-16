import { icd10Display, type DiagnosisCode, type VisitHistory } from "@careconnect/validation";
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

/** "I10 Essential (primary) hypertension", one to a line, or "" for none. */
export const codesText = (codes: DiagnosisCode[] | null) =>
  (codes ?? []).map((c) => `${icd10Display(c.code)} ${c.title}`).join("\n");

/** The diagnosis as written, or else its first code's title. */
export const diagnosisTitle = (note: { diagnosis: string | null; diagnosisCodes: DiagnosisCode[] | null }) =>
  note.diagnosis || note.diagnosisCodes?.[0]?.title || "";
