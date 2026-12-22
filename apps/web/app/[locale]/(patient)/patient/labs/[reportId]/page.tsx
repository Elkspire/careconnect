import { ArrowDown, ArrowLeft, ArrowUp, Check, FlaskConical, MessageSquareText, TriangleAlert } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Link } from "@/i18n/navigation";
import { getMyLabReport, type LabResult } from "@/lib/api/labs";
import { formatClinicDay } from "@/lib/format-time";
import { bySection, FLAG_TONE, rangeText, STATUS_TONE } from "@/lib/labs";
import { PrintButton } from "@/components/print-button";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";

const FLAG_ICON = { low: ArrowDown, high: ArrowUp, normal: Check, abnormal: TriangleAlert } as const;

/**
 * One lab report: each value beside the lab's own range, what the test
 * measures and what a high or low one can mean, and the clinic's note. The
 * notes explain the test, never the patient.
 */
export default async function PatientLabReportPage(props: PageProps<"/[locale]/patient/labs/[reportId]">) {
  const { locale, reportId } = await props.params;
  const [t, tRange, tAnalyte, report] = await Promise.all([
    getTranslations("labs"),
    getTranslations("labs.range"),
    getTranslations("labs.analytes"),
    getMyLabReport(reportId),
  ]);
  if (!report) notFound();
  const outside = report.results.filter((r) => r.flag && r.flag !== "normal").length;

  const result = (r: LabResult) => {
    const range = rangeText(tRange, r);
    return (
      <li key={r.id} data-result={r.name} data-flag={r.flag ?? ""} className="break-inside-avoid py-4 first:pt-0 last:pb-0">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <p dir="auto" className="font-semibold text-text rtl:text-right">
            {r.name}
          </p>
          {r.flag && (
            <Badge tone={FLAG_TONE[r.flag]} icon={FLAG_ICON[r.flag]}>
              {t(`flag.${r.flag}`)}
            </Badge>
          )}
        </div>
        <p className="mt-1 flex flex-wrap items-baseline gap-x-3">
          <bdi dir="ltr" className={`text-xl font-bold ${r.flag && r.flag !== "normal" ? "text-warning-fg" : "text-text"}`}>
            {r.value}
            {r.unit && <span className="ms-1 text-sm font-normal text-text-muted">{r.unit}</span>}
          </bdi>
          <span className="text-sm text-text-muted">{range ? t("normalRange", { range }) : t("noRange")}</span>
        </p>
        {r.analyte && (
          <p className="mt-2 max-w-prose text-sm leading-relaxed text-text-muted rtl:leading-loose">
            {tAnalyte(`${r.analyte}.about`)}
            {(r.flag === "high" || r.flag === "low") && (
              <span className="mt-1 block text-text">{tAnalyte(`${r.analyte}.${r.flag}`)}</span>
            )}
          </p>
        )}
      </li>
    );
  };

  return (
    <div className="print-page max-w-3xl">
      <Link href="/patient/labs" className="tap-target mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-primary-700 print:hidden">
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {t("back")}
      </Link>
      <PageHeader icon={FlaskConical} kicker={report.forName} title={report.testName} />

      <Card>
        <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
          {(
            [
              ["for", report.forName],
              ["reportedOn", formatClinicDay(report.reportedOn, locale)],
              ["lab", report.labName ?? "—"],
              ["addedBy", report.practiceName],
            ] as const
          ).map(([key, value]) => (
            <div key={key}>
              <dt className="text-xs text-text-muted">{t(key)}</dt>
              <dd dir="auto" className="font-semibold text-text rtl:text-right">
                {value}
              </dd>
            </div>
          ))}
        </dl>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <Badge tone={STATUS_TONE[report.status]}>
            {report.status === "review" ? t("outside", { count: outside }) : t(`status.${report.status}`)}
          </Badge>
          <div className="flex flex-wrap gap-2 print:hidden">
            <PrintButton label={t("print")} />
            <PrintButton label={t("savePdf")} />
          </div>
        </div>
      </Card>

      {report.note && (
        <Card as="section" className="mt-4 break-inside-avoid border-s-4 border-s-primary-600">
          <h2 className="flex items-center gap-2 text-sm font-bold text-text">
            <MessageSquareText aria-hidden className="size-4 text-primary-700" />
            {report.addedByName ? t("noteFrom", { name: report.addedByName }) : t("note")}
          </h2>
          <p dir="auto" className="mt-2 text-sm leading-relaxed whitespace-pre-line text-text rtl:text-right">
            {report.note}
          </p>
        </Card>
      )}

      {bySection(report.results).map(({ section, results }, _i, all) => (
        <Card key={section ?? ""} as="section" className="mt-4">
          {(section || all.length > 1) && (
            <h2 dir="auto" className="mb-4 text-base font-bold text-text rtl:text-right">
              {section ?? t("otherResults")}
            </h2>
          )}
          <ul className="flex flex-col divide-y divide-border">{results.map(result)}</ul>
        </Card>
      ))}

      <div className="mt-4">
        <Alert tone="info" title={t("disclaimerTitle")} description={t("disclaimer")} />
      </div>
      <Link
        href="/directory"
        className="tap-target mt-4 inline-flex items-center rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary no-underline transition hover:bg-primary-800 print:hidden"
      >
        {t("bookVisit")}
      </Link>
    </div>
  );
}
