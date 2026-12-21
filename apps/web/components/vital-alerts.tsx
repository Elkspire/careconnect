import { AlertTriangle, Phone } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import type { VitalAlert } from "@/lib/api/clinic";
import { formatClinicDateTime, formatClinicDay } from "@/lib/format-time";
import { ageInYears } from "@/lib/patient-display";
import { MEASURE_UNIT } from "@/lib/readings";
import { recordPath } from "@/lib/record-path";
import { acknowledgeVitalAlertAction } from "@/app/[locale]/(clinic)/actions";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { InitialsAvatar } from "@/components/ui/avatar";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";

const ltr = (value: string) => `⁦${value}⁩`;

/** What an alert is about, a line each: readings out of range, then the practice's rules that were met. */
export async function AlertLines({ alert, locale }: { alert: VitalAlert; locale: string }) {
  const [t, tVitals, tPre] = await Promise.all([
    getTranslations("clinic.alerts"),
    getTranslations("clinic.vitals"),
    getTranslations("preVisit"),
  ]);
  const lines = [
    ...alert.readings.map((r) =>
      t("reading", {
        measure: tVitals(`measures.${r.measure}`),
        // Isolated left to right, or Urdu reverses "89 %".
        value: ltr(`${r.value} ${MEASURE_UNIT[r.measure]}`),
        flag: tVitals(`flags.${r.flag}`),
      }),
    ),
    ...alert.ruleHits.map((hit) => {
      switch (hit.kind) {
        case "reading":
          return t(`rule.${hit.direction}`, {
            measure: tVitals(`measures.${hit.measure}`),
            value: ltr(`${hit.value} ${MEASURE_UNIT[hit.measure]}`),
            threshold: ltr(String(hit.threshold)),
            checks: hit.checks,
          });
        case "weight_gain":
          return t("rule.weightGain", { gain: ltr(`+${hit.gain} kg`), value: ltr(`${hit.value} kg`), days: hit.days });
        case "missed_doses":
          return t("rule.missedDoses", {
            drug: hit.drugName,
            days: hit.days,
            date: formatClinicDay(hit.since, locale),
          });
        case "red_flag":
          return t("rule.redFlag", { symptom: tPre(`symptoms.${hit.symptom}`) });
      }
    }),
  ];
  return (
    <ul className="text-sm font-semibold text-danger-fg">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

/**
 * "High-acuity alerts", on the Today and Alerts pages: vitals out of the
 * patient's targets or the usual ranges, or one of the practice's rules
 * met, or a red flag on a pre-visit form (0068), until a clinician
 * acknowledges them. Raised by the API when vitals
 * are saved (missed doses: each morning), and live like the queue (0052,
 * 0062). Renders nothing when there are none.
 */
export async function VitalAlerts({
  locale,
  clinicSlug,
  clinicId,
  alerts,
  widget = false,
}: {
  locale: string;
  clinicSlug: string;
  clinicId: string;
  alerts: VitalAlert[];
  /** On the dashboard: fills its place there, and says so when there are none. */
  widget?: boolean;
}) {
  if (alerts.length === 0 && !widget) return null;
  const [t, tCare] = await Promise.all([
    getTranslations("clinic.alerts"),
    getTranslations("clinic.patientCare"),
  ]);

  return (
    <Card as="section" className={widget ? "h-full" : "mb-5"} padding={widget ? "md" : "lg"}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 basis-60 items-start gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-danger-bg text-danger-fg">
            <AlertTriangle aria-hidden className="size-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-text">{t("heading")}</h2>
            <p className="text-xs text-text-muted rtl:leading-loose">{t("subtitle")}</p>
          </div>
        </div>
        {alerts.length > 0 && <Badge tone="red">{t("open", { count: alerts.length })}</Badge>}
      </div>
      {alerts.length === 0 && (
        <p className="rounded-lg bg-surface-muted py-6 text-center text-sm text-text-muted">{t("none")}</p>
      )}
      <ul className="flex flex-col gap-3">
        {alerts.map((alert) => {
          const age = ageInYears(alert.dob);
          const facts = [
            age !== null && tCare("ageShort", { age }),
            alert.gender && tCare(`genderShort.${alert.gender}` as "genderShort.male"),
            alert.mrn,
          ].filter(Boolean);
          const subject = { patientId: alert.patientId, familyMemberId: alert.familyMemberId };
          const aboutMedicine = alert.ruleHits.some((hit) => hit.kind === "missed_doses");
          const visitId = alert.preVisitAppointmentId;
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
                <AlertLines alert={alert} locale={locale} />
                <p className="text-xs text-text-muted rtl:leading-loose">
                  {[
                    t(visitId ? "sourceForm" : aboutMedicine ? "sourceMedicine" : "source", { time: formatClinicDateTime(alert.raisedAt, locale) }),
                    alert.recordedByName && t("recordedBy", { name: alert.recordedByName }),
                    alert.doctorName && t("doctor", { name: alert.doctorName }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {alert.phone &&
                  // Masked for this person (the clinic hides numbers): shown, but not a link.
                  (alert.phone.includes("•") ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-2 text-sm text-text-muted">
                      <Phone aria-hidden className="size-4" />
                      <bdi dir="ltr">{alert.phone}</bdi>
                    </span>
                  ) : (
                    <a
                      href={`tel:${alert.phone}`}
                      className="tap-target inline-flex items-center gap-1.5 rounded-md border border-border-strong bg-surface px-3 py-2 text-sm font-semibold text-text no-underline transition hover:bg-surface-muted"
                    >
                      <Phone aria-hidden className="size-4" />
                      <span className="sr-only">{t("call", { name: alert.fullName })}</span>
                      <bdi dir="ltr">{alert.phone}</bdi>
                    </a>
                  ))}
                <Link
                  href={
                    visitId
                      ? `/clinic/${clinicSlug}/clinical-notes/${visitId}`
                      : `${recordPath(clinicSlug, subject)}?tab=${aboutMedicine ? "medications" : "vitals"}`
                  }
                  className="tap-target inline-flex items-center rounded-md border border-border-strong bg-surface px-3 py-2 text-sm font-semibold text-text transition hover:bg-surface-muted"
                >
                  {t(visitId ? "openVisit" : "openRecord")}
                </Link>
                <Modal
                  triggerVariant="primary"
                  trigger={
                    <>
                      {t("acknowledge")} <span className="sr-only">{alert.fullName}</span>
                    </>
                  }
                  title={t("acknowledgeLabel", { name: alert.fullName })}
                  description={<AlertLines alert={alert} locale={locale} />}
                  formAction={acknowledgeVitalAlertAction.bind(null, locale, clinicSlug, clinicId, alert.id)}
                  submitLabel={t("acknowledge")}
                >
                  <FormField label={t("noteLabel")}>
                    <textarea
                      name="note"
                      rows={3}
                      maxLength={500}
                      dir="auto"
                      placeholder={t("notePlaceholder")}
                      className="w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600"
                    />
                  </FormField>
                </Modal>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
