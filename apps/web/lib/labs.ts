import type { LabAnalyte } from "@careconnect/shared-types";
import type { LabFlag } from "@careconnect/validation";
import type { BadgeTone } from "@/components/ui/badge";
import type { LabReportStatus } from "@/lib/api/labs";

/** As labs print them, for filling the clinic's form: a report reads the same in every language. */
export const LAB_ANALYTE_NAMES: Record<LabAnalyte, string> = {
  hemoglobin: "Haemoglobin (Hb)",
  wbc: "White blood cells (WBC)",
  platelets: "Platelets",
  mcv: "MCV",
  total_cholesterol: "Total cholesterol",
  ldl: "LDL cholesterol",
  hdl: "HDL cholesterol",
  triglycerides: "Triglycerides",
  fasting_glucose: "Fasting blood sugar",
  hba1c: "HbA1c",
  alt: "ALT (SGPT)",
  ast: "AST (SGOT)",
  alp: "Alkaline phosphatase (ALP)",
  bilirubin: "Bilirubin, total",
  creatinine: "Creatinine",
  urea: "Urea",
  uric_acid: "Uric acid",
  sodium: "Sodium",
  potassium: "Potassium",
  tsh: "TSH",
  free_t4: "Free T4",
  vitamin_d: "Vitamin D (25-OH)",
  vitamin_b12: "Vitamin B12",
  ferritin: "Ferritin",
};
export const LAB_PANEL_NAMES = {
  cbc: "Complete blood count (CBC)",
  lipids: "Lipid profile",
  diabetes: "Blood sugar",
  liver: "Liver function (LFT)",
  kidney: "Kidney function (RFT)",
  thyroid: "Thyroid profile",
  vitamins: "Vitamins and iron",
} as const;

/** Outside either way is amber: high isn't always worse than low. */
export const FLAG_TONE: Record<LabFlag, BadgeTone> = {
  low: "orange",
  high: "orange",
  abnormal: "orange",
  normal: "green",
};
export const STATUS_TONE: Record<LabReportStatus, BadgeTone> = { review: "orange", normal: "green", unknown: "gray" };

type RangeText = (key: "between" | "atLeast" | "atMost", values: Record<string, string>) => string;

/** "40 – 60", "Up to 100", "Negative"; null when the report gave none. */
export function rangeText(
  t: RangeText,
  r: { refLow: number | null; refHigh: number | null; refText: string | null },
): string | null {
  if (r.refLow !== null && r.refHigh !== null) return t("between", { low: String(r.refLow), high: String(r.refHigh) });
  if (r.refLow !== null) return t("atLeast", { low: String(r.refLow) });
  if (r.refHigh !== null) return t("atMost", { high: String(r.refHigh) });
  return r.refText;
}

/** Results under their printed headings, in the printout's order. */
export function bySection<T extends { section: string | null }>(results: T[]): Array<{ section: string | null; results: T[] }> {
  const groups = new Map<string | null, T[]>();
  for (const r of results) groups.set(r.section, [...(groups.get(r.section) ?? []), r]);
  return [...groups].map(([section, results]) => ({ section, results }));
}
