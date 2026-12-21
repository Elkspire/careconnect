import { FlaskConical } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import type { ClinicLabReport } from "@/lib/api/labs";
import type { FormResult } from "@/lib/form-result";
import { formatClinicDay } from "@/lib/format-time";
import { FLAG_TONE, rangeText, STATUS_TONE } from "@/lib/labs";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Modal } from "@/components/ui/overlay";
import { Table, Tbody, Td, Th, Thead, Tr } from "@/components/ui/table";

/**
 * The record's Labs tab: reports typed in from the labs' printouts, newest
 * first, each value beside that lab's own range. The patient reads the same
 * reports, with plain-language notes.
 */
export async function RecordLabs({
  locale,
  reports,
  add,
  edit,
  remove,
}: {
  locale: string;
  reports: ClinicLabReport[];
  /** "Add lab report", for staff who may. */
  add: ReactNode;
  /** Undefined for staff who may not change them. */
  edit?: (report: ClinicLabReport) => ReactNode;
  remove?: (reportId: string) => () => Promise<FormResult>;
}) {
  const t = await getTranslations("clinic.labs");
  const tl = await getTranslations("labs");
  const tRange = await getTranslations("labs.range");
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-text">{t("heading")}</h2>
          <p className="mt-0.5 text-xs text-text-muted rtl:leading-loose">{t("subtitle")}</p>
        </div>
        {add}
      </div>
      {reports.length === 0 && (
        <div className="rounded-lg border border-border bg-surface shadow-sm">
          <EmptyState icon={FlaskConical} title={t("empty")} description={t("emptyHint")} />
        </div>
      )}
      {reports.map((report) => (
        <section
          key={report.id}
          data-lab-report={report.testName}
          className="overflow-hidden rounded-lg border border-border bg-surface shadow-sm"
        >
          <div className="flex flex-wrap items-start justify-between gap-3 p-4">
            <div>
              <h3 dir="auto" className="flex flex-wrap items-center gap-2 font-bold text-text">
                {report.testName}
                <Badge tone={STATUS_TONE[report.status]}>{tl(`status.${report.status}`)}</Badge>
              </h3>
              <p className="mt-0.5 text-xs text-text-muted">
                {[
                  formatClinicDay(report.reportedOn, locale),
                  report.labName,
                  report.addedByName && t("addedBy", { name: report.addedByName }),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            {(edit || remove) && (
              <div className="flex flex-wrap gap-2">
                {edit?.(report)}
                {remove && (
                  <Modal
                    trigger={t("delete")}
                    triggerVariant="danger"
                    title={t("deleteTitle", { name: report.testName })}
                    formAction={remove(report.id)}
                    submitLabel={t("delete")}
                    submitTone="danger"
                  >
                    <p className="text-sm text-text-muted">{t("deleteHint")}</p>
                  </Modal>
                )}
              </div>
            )}
          </div>
          <div className="relative overflow-x-auto border-t border-border">
            <Table>
              <Thead>
                <Tr>
                  <Th>{t("columns.test")}</Th>
                  <Th>{t("columns.value")}</Th>
                  <Th>{t("columns.range")}</Th>
                  <Th>{""}</Th>
                </Tr>
              </Thead>
              <Tbody>
                {report.results.map((r) => (
                  <Tr key={r.id}>
                    <Td>
                      <span dir="auto" className="block font-semibold rtl:text-right">
                        {r.name}
                      </span>
                      {r.section && <span className="block text-xs text-text-muted">{r.section}</span>}
                    </Td>
                    <Td>
                      <bdi dir="ltr" className="whitespace-nowrap">
                        <b>{r.value}</b> {r.unit}
                      </bdi>
                    </Td>
                    <Td>
                      <span className="text-text-muted">{rangeText(tRange, r) ?? "—"}</span>
                    </Td>
                    <Td>{r.flag && <Badge tone={FLAG_TONE[r.flag]}>{tl(`flag.${r.flag}`)}</Badge>}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </div>
          {report.note && (
            <p dir="auto" className="border-t border-border px-4 py-3 text-sm whitespace-pre-line text-text rtl:text-right">
              <b>{t("noteLabel")}</b> {report.note}
            </p>
          )}
        </section>
      ))}
    </div>
  );
}
