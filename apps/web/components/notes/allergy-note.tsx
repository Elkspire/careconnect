import type { AllergyMatch } from "@careconnect/validation";
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

/** Why a medicine may not be safe with the patient's recorded allergies. */
export function AllergyNote({ match }: { match: AllergyMatch }) {
  const t = useTranslations("prescription.allergy");
  return (
    <p
      role="status"
      data-allergy={match.match}
      className={`flex items-start gap-2 rounded-md px-3 py-2 text-sm ${match.match === "related" ? "bg-warning-bg text-warning-fg" : "bg-danger-bg font-semibold text-danger-fg"}`}
    >
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>{t(match.match, { allergy: match.allergy })}</span>
    </p>
  );
}
