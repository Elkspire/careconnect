"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { directoryHref, FEE_ANY, FEE_MIN, FEE_STEP, type DirectoryFilters } from "@/lib/directory-filters";
import { formatFee } from "@/lib/format-fee";

/**
 * The directory's highest-fee slider. The label follows the thumb; the
 * results reload once it settles.
 */
export function FeeSlider({ filters }: { filters: DirectoryFilters }) {
  const t = useTranslations("directory.filters");
  const locale = useLocale();
  const router = useRouter();
  const applied = filters.maxFee ?? FEE_ANY;
  const [fee, setFee] = useState(applied);
  const [lastApplied, setLastApplied] = useState(applied);
  // "Clear filters" and the back button change the address under us.
  if (applied !== lastApplied) {
    setLastApplied(applied);
    setFee(applied);
  }

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), [filters]);

  function onChange(value: number) {
    setFee(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      router.replace(directoryHref({ ...filters, maxFee: value < FEE_ANY ? value : undefined }), { scroll: false });
    }, 400);
  }

  const shown = fee < FEE_ANY ? t("upTo", { fee: formatFee(fee, locale) }) : t("anyFee");
  return (
    <label className="block w-full sm:w-64">
      <span className="mb-1.5 flex items-baseline justify-between gap-3 text-xs font-semibold text-text-label">
        {filters.video ? t("maxVideoFee") : t("maxFee")}
        <span className="text-sm text-primary-700">{shown}</span>
      </span>
      <input
        type="range"
        min={FEE_MIN}
        max={FEE_ANY}
        step={FEE_STEP}
        value={fee}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-valuetext={shown}
        className="tap-target w-full cursor-pointer accent-primary-700"
      />
    </label>
  );
}
