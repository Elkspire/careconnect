import { AlertTriangle } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import type { VitalAlert } from "@/lib/api/clinic";
import { formatClinicDateTime } from "@/lib/format-time";
import { ageInYears } from "@/lib/patient-display";
import { MEASURE_UNIT } from "@/lib/readings";
import { recordPath } from "@/lib/record-path";
import { acknowledgeVitalAlertAction } from "@/app/[locale]/(clinic)/actions";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { InitialsAvatar } from "@/components/ui/avatar";
import { SubmitButton } from "@/components/ui/submit-button";

/**
 * The Today page's "High-acuity alerts": visits whose vitals were out of
 * the patient's targets or the usual ranges, until a clinician
 * acknowledges them. Raised by the API when vitals are saved, and live
 * like the queue (0052). Renders nothing when there are none.
 */
export async function VitalAlerts({
  locale,
  clinicSlug,
  clinicId,
  alerts,
}: {
  locale: string;
  clinicSlug: string;
  clinicId: string;
  alerts: VitalAlert[];
}) {
  if (alerts.length === 0) return null;
  const [t, tVitals, tCare] = await Promise.all([
    getTranslations("clinic.alerts"),
    getTranslations("clinic.vitals"),
    getTranslations("clinic.patientCare"),
  ]);

  return (
    <Card as="section" className="mb-5" padding="lg">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-danger-bg text-danger-fg">
            <AlertTriangle aria-hidden className="size-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-text">{t("heading")}</h2>
            <p className="text-xs text-text-muted rtl:leading-loose">{t("subtitle")}</p>
          </div>
        </div>
        <Badge tone="red">{t("open", { count: alerts.length })}</Badge>
      </div>
      <ul className="flex flex-col gap-3">
        {alerts.map((alert) => {
          const age = ageInYears(alert.dob);
          const facts = [
            age !== null && tCare("ageShort", { age }),
            alert.gender && tCare(`genderShort.${alert.gender}` as "genderShort.male"),
            alert.mrn,
          ].filter(Boolean);
          const subject = { patientId: alert.patientId, familyMemberId: alert.familyMemberId };
          return (
            <li
              key={alert.id}
              data-alert={alert.fullName}
              className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3"
            >
              <InitialsAvatar name={alert.fullName} size="sm" />
              <div className="min-w-0 flex-1 basis-56">
                <p className="font-semibold text-text">
                  <bdi>{alert.fullName}</bdi>{" "}
                  <span className="text-xs font-normal text-text-muted">{facts.join(" · ")}</span>
                </p>
                <ul className="text-sm font-semibold text-danger-fg">
                  {alert.readings.map((r) => (
                    <li key={r.measure}>
                      {t("reading", {
                        measure: tVitals(`measures.${r.measure}`),
                        // Isolated left to right, or Urdu reverses "89 %".
                        value: `⁦${r.value} ${MEASURE_UNIT[r.measure]}⁩`,
                        flag: tVitals(`flags.${r.flag}`),
                      })}
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-text-muted rtl:leading-loose">
                  {[
                    t("source", { time: formatClinicDateTime(alert.raisedAt, locale) }),
                    alert.recordedByName && t("recordedBy", { name: alert.recordedByName }),
                    alert.doctorName && t("doctor", { name: alert.doctorName }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Link
                  href={`${recordPath(clinicSlug, subject)}?tab=vitals`}
                  className="tap-target inline-flex items-center rounded-md border border-border-strong bg-surface px-3 py-2 text-sm font-semibold text-text transition hover:bg-surface-muted"
                >
                  {t("openRecord")}
                </Link>
                <form action={acknowledgeVitalAlertAction.bind(null, locale, clinicSlug, clinicId, alert.id)}>
                  <SubmitButton
                    aria-label={t("acknowledgeLabel", { name: alert.fullName })}
                    className="tap-target inline-flex items-center rounded-md bg-primary-700 px-3 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800"
                  >
                    {t("acknowledge")}
                  </SubmitButton>
                </form>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
