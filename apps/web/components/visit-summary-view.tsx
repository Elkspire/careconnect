import { CalendarPlus, Phone } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { PrescriptionLines } from "@/components/notes/prescription-lines";
import { Card } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";
import type { VisitSummary } from "@/lib/api/visit-summaries";
import { formatClinicDay } from "@/lib/format-time";
import { codesText } from "@/lib/visit-history";

function Section({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section className="border-t border-border py-4 first:border-t-0 first:pt-0 last:pb-0">
      <h2 className="mb-1.5 text-xs font-semibold text-text-label">{heading}</h2>
      {children}
    </section>
  );
}

/** What the doctor sent after a visit, for the patient: signed in, or from the link in a text. */
export function VisitSummaryView({ summary }: { summary: VisitSummary }) {
  const t = useTranslations("visitSummary");
  const locale = useLocale();
  // The titles say what the codes do; the numbers mean nothing to a patient.
  const diagnosis = summary.diagnosis || codesText(summary.diagnosisCodes).replace(/^\S+ /gm, "");

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-[22px] font-bold text-text rtl:leading-loose">{t("heading")}</h1>
        <p className="font-semibold text-text">
          <bdi>{summary.patientFullName}</bdi>
        </p>
        <p className="text-sm text-text-muted rtl:leading-loose">
          <bdi>{summary.practitionerName}</bdi> · <bdi>{summary.clinicName}</bdi> ·{" "}
          {formatClinicDay(summary.scheduledStart, locale)}
        </p>
      </div>

      <Card padding="lg">
        {diagnosis && (
          <Section heading={t("diagnosis")}>
            <p dir="auto" className="whitespace-pre-wrap text-text">
              {diagnosis}
            </p>
          </Section>
        )}
        <Section heading={t("medicines")}>
          {summary.medicinesPending ? (
            <p className="text-sm text-text">{t("medicinesPending")}</p>
          ) : summary.medicines.length > 0 ? (
            <PrescriptionLines items={summary.medicines} />
          ) : (
            <p className="text-sm text-text-muted">{t("noMedicines")}</p>
          )}
        </Section>
        {summary.advice && (
          <Section heading={t("advice")}>
            <p dir="auto" className="whitespace-pre-wrap text-text">
              {summary.advice}
            </p>
          </Section>
        )}
        {summary.followUpOn && (
          <Section heading={t("followUp")}>
            <p className="text-text">{formatClinicDay(summary.followUpOn, locale)}</p>
            <Link
              href={`/patient/book/${summary.practitionerSlug}/${summary.clinicSlug}`}
              className="tap-target mt-2 inline-flex items-center gap-2 rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary no-underline transition hover:bg-primary-800"
            >
              <CalendarPlus aria-hidden className="size-4" />
              {t("book")}
            </Link>
          </Section>
        )}
      </Card>

      {summary.clinicPhone && (
        <p className="text-sm text-text-muted">
          {t("questions")}{" "}
          <a
            href={`tel:${summary.clinicPhone}`}
            className="inline-flex items-center gap-1 py-2 font-semibold text-primary-700 underline"
          >
            <Phone aria-hidden className="size-3.5" />
            <bdi dir="ltr">{summary.clinicPhone}</bdi>
          </a>
        </p>
      )}
    </div>
  );
}
