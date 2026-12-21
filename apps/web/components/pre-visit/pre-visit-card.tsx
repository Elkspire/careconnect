import { ClipboardList, Siren } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { redFlagsIn } from "@careconnect/shared-types";
import type { PreVisitForm } from "@/lib/api/booking";
import { formatClinicDateTime } from "@/lib/format-time";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

/** What the patient sent before the visit, for whoever treats them. */
export async function PreVisitCard({ form }: { form: PreVisitForm }) {
  const [t, locale] = await Promise.all([getTranslations("preVisit"), getLocale()]);
  const flags = redFlagsIn(form.symptoms);
  const others = form.symptoms.filter((s) => !(flags as string[]).includes(s));
  const answers = [
    { label: t("otherLabel"), value: form.otherSymptoms },
    { label: t("discussLabel"), value: form.discuss },
    { label: t("longTermConditionsLabel"), value: form.longTermConditions },
    { label: t("medicinesLabel"), value: form.medicines },
    { label: t("allergiesLabel"), value: form.allergies },
  ].filter((a) => a.value);

  return (
    <div className="mb-4" data-pre-visit="">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-bold text-text">
            <ClipboardList aria-hidden className="size-4 text-primary-600" />
            {t("clinic.heading")}
          </h2>
          <span className="text-xs text-text-muted">{t("clinic.sentAt", { time: formatClinicDateTime(form.submittedAt, locale) })}</span>
        </div>
        {flags.length > 0 && (
          <div className="mt-3 flex items-start gap-2 rounded-md bg-danger-bg px-3 py-2 text-sm text-danger-fg">
            <Siren aria-hidden className="mt-0.5 size-4 shrink-0" />
            <p>
              <b>{t("clinic.redFlags")}</b> {flags.map((s) => t(`symptoms.${s}`)).join(", ")}
            </p>
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          {others.map((s) => (
            <Badge key={s} tone="gray">
              {t(`symptoms.${s}`)}
            </Badge>
          ))}
          <Badge tone="gray">{t(form.seenBefore ? "clinic.seenBefore" : "clinic.firstVisit")}</Badge>
        </div>
        {answers.length > 0 && (
          <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
            {answers.map((a) => (
              <div key={a.label}>
                <dt className="text-xs font-semibold text-text-muted">{a.label}</dt>
                <dd className="mt-0.5 whitespace-pre-wrap text-sm text-text">
                  <bdi>{a.value}</bdi>
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Card>
    </div>
  );
}
