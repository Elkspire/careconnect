import { Phone, Siren } from "lucide-react";
import { useTranslations } from "next-intl";
import type { RedFlagSymptom } from "@careconnect/shared-types";

/** Tells the patient not to wait for the appointment. */
export function RedFlagWarning({ flags }: { flags: RedFlagSymptom[] }) {
  const t = useTranslations("preVisit");
  return (
    <div data-red-flag="" className="rounded-lg border-2 border-danger-fg bg-danger-bg p-4 text-danger-fg">
      <p className="flex items-start gap-2 text-base font-bold">
        <Siren aria-hidden className="mt-0.5 size-5 shrink-0" />
        {t("redFlag.title")}
      </p>
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {flags.map((flag) => (
          <li key={flag} className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold">
            {t(`symptoms.${flag}`)}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-sm">{t("redFlag.body")}</p>
      <a
        href="tel:1122"
        className="tap-target mt-3 inline-flex items-center gap-2 rounded-md bg-danger-fg px-4 py-2 text-sm font-bold text-danger-bg no-underline"
      >
        <Phone aria-hidden className="size-4" />
        {t("redFlag.call")}
      </a>
      <p className="mt-2 text-xs">{t("redFlag.clinicNote")}</p>
    </div>
  );
}
