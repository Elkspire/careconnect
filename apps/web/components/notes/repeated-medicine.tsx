"use client";

import type { RepeatedMedicine } from "@careconnect/validation";
import { TriangleAlert } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { formatClinicDay } from "@/lib/format-time";

/** Why a medicine is flagged: what it repeats, and where that is. */
export function RepeatedMedicineNote({ repeat }: { repeat: RepeatedMedicine }) {
  const t = useTranslations("prescription.repeat");
  const locale = useLocale();
  const format = useFormatter();
  const { name, source, since } = repeat.other;
  const where = t(source, { name, date: since ? formatClinicDay(since, locale) : "" });
  const why =
    repeat.match === "kind"
      ? t("sameKind", { kind: t(`kind.${repeat.kind}`) })
      : // "Amlodipine" twice needs no explaining; "Calpol" and "Panadol" does.
        repeat.ingredients.every(
            (i) => name.toLowerCase().includes(i) && repeat.drugName.toLowerCase().includes(i),
          )
        ? null
        : t("ingredients", { names: format.list(repeat.ingredients) });
  return (
    <p
      role="status"
      data-repeat={repeat.match}
      className={`flex items-start gap-2 rounded-md px-3 py-2 text-sm ${repeat.match === "same" ? "bg-danger-bg text-danger-fg" : "bg-warning-bg text-warning-fg"}`}
    >
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>
        {where} {why}
      </span>
    </p>
  );
}

/**
 * "I've seen it": must be ticked before saving. It clears when the repeats
 * change, so a tick only ever covers what was on screen.
 */
export function RepeatsSeen({ repeats, name }: { repeats: RepeatedMedicine[]; name?: string }) {
  const t = useTranslations("prescription.repeat");
  if (repeats.length === 0) return null;
  return (
    <label className="flex items-start gap-2">
      <input
        key={repeats.map((r) => `${r.drugName}|${r.other.name}|${r.other.source}`).join("\n")}
        type="checkbox"
        name={name}
        required
        className="mt-0.5 size-4 accent-primary-600"
      />
      <span className="text-sm text-text">{t("confirm")}</span>
    </label>
  );
}
