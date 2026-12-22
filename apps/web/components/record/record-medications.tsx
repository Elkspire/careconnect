import { Pill } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { matchAllergies } from "@careconnect/validation";
import type { ReactNode } from "react";
import type { Medication } from "@/lib/api/clinic";
import type { FormResult } from "@/lib/form-result";
import { formatClinicDateTime, formatClinicDay } from "@/lib/format-time";
import { adherenceBadge, scheduleText } from "@/lib/medicines";
import { Badge } from "@/components/ui/badge";
import { AllergyNote } from "@/components/notes/allergy-note";
import { SubmitButton } from "@/components/ui/submit-button";
import { EmptyState } from "@/components/ui/empty-state";
import { Modal } from "@/components/ui/overlay";
import { FormField } from "@/components/ui/form-field";
import { Table, TableScroll, Tbody, Td, Th, Thead, Tr } from "@/components/ui/table";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/**
 * The record's Medications tab: what the patient is on, with each one's
 * adherence from their check-ins over the last 30 days, then medicines
 * stopped or finished. Clinical staff add and stop them; one added by a
 * nurse or junior doctor waits here until a doctor confirms it.
 */
export async function RecordMedications({
  locale,
  medications,
  today,
  allergies,
  add,
  confirm,
  stop,
}: {
  locale: string;
  /** Newest first. */
  medications: Medication[];
  /** The clinic-local date: a course that ended before it is past. */
  today: string;
  /** Recorded for the patient: a medicine waiting is checked against them. */
  allergies: string[];
  /** "Add medication", for staff who may. */
  add: ReactNode;
  /** Confirms one that's waiting; undefined for staff who may not. */
  confirm?: (medicationId: string) => () => Promise<void>;
  /** Stops one; undefined for staff who may not. */
  stop?: (medicationId: string) => (formData: FormData) => Promise<FormResult>;
}) {
  const t = await getTranslations("clinic.medications");
  const tm = await getTranslations("medicines");
  const isCurrent = (m: Medication) => !m.stoppedAt && (!m.endDate || m.endDate >= today);
  const current = medications.filter(isCurrent);
  const past = medications.filter((m) => !isCurrent(m));
  const day = (date: string) => formatClinicDay(date, locale);

  const name = (m: Medication) => (
    <>
      <span dir="auto" className="block font-semibold text-text rtl:text-right">
        {m.drugName}
      </span>
      {(m.dose || m.timing) && (
        <span className="block text-xs text-text-muted">
          {[m.dose && <bdi key="dose" dir="auto">{m.dose}</bdi>, m.timing && tm(`timing.${m.timing}`)]
            .filter(Boolean)
            .reduce<ReactNode[]>((parts, part, i) => (i ? [...parts, " · ", part] : [part]), [])}
        </span>
      )}
    </>
  );

  return (
    <div className="flex flex-col gap-5">
      <section className="overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3 p-4">
          <div>
            <h2 className="text-base font-bold text-text">{t("heading")}</h2>
            <p className="mt-0.5 text-xs text-text-muted rtl:leading-loose">{t("subtitle")}</p>
          </div>
          {add}
        </div>
        {current.length === 0 ? (
          <EmptyState icon={Pill} title={t("empty")} description={t("emptyHint")} />
        ) : (
          <div className="relative overflow-x-auto border-t border-border">
            <Table>
              <Thead>
                <Tr>
                  <Th>{t("columns.medication")}</Th>
                  <Th>{t("columns.schedule")}</Th>
                  <Th>{t("columns.dates")}</Th>
                  <Th>{t("columns.addedBy")}</Th>
                  <Th>{t("columns.adherence")}</Th>
                  {stop && <Th>{""}</Th>}
                </Tr>
              </Thead>
              <Tbody>
                {current.map((m) => {
                  const badge = adherenceBadge(tm, m.adherence);
                  return (
                    <Tr key={m.id}>
                      <Td>
                        <div data-medication={m.drugName}>{name(m)}</div>
                        {m.awaitingConfirmation &&
                          matchAllergies([m.drugName], allergies).map((match) => (
                            <div key={match.index} className="mt-1.5">
                              <AllergyNote match={match} />
                            </div>
                          ))}
                      </Td>
                      <Td>
                        <span className="text-sm">{scheduleText(tm, locale, m)}</span>
                      </Td>
                      <Td>
                        <span className="text-sm whitespace-nowrap">
                          {day(m.startDate)} – {m.endDate ? day(m.endDate) : t("ongoing")}
                        </span>
                      </Td>
                      <Td>
                        <span className="text-sm">{m.addedByName ?? "—"}</span>
                        {m.confirmedAt && (
                          <span className="block text-xs text-text-muted">
                            {t("confirmedBy", { name: m.confirmedByName ?? "—" })}
                          </span>
                        )}
                      </Td>
                      <Td>
                        {m.awaitingConfirmation ? (
                          <span data-awaiting-confirmation className="inline-flex flex-col items-start gap-0.5">
                            <Badge tone="orange">{t("awaiting")}</Badge>
                            <span className="text-xs text-text-muted">{t("awaitingHint")}</span>
                          </span>
                        ) : (
                          <span data-adherence={m.adherence.status} className="inline-flex flex-col items-start gap-0.5">
                            <Badge tone={badge.tone}>{badge.label}</Badge>
                            {m.adherence.status === "measured" && (
                              <span className="text-xs text-text-muted">
                                {t("doses", { taken: m.adherence.taken, due: m.adherence.due })}
                              </span>
                            )}
                            {m.lastTakenAt && (
                              <span data-last-taken className="text-xs text-text-muted">
                                {t("lastTaken", { time: formatClinicDateTime(m.lastTakenAt, locale) })}
                              </span>
                            )}
                          </span>
                        )}
                      </Td>
                      {stop && (
                        <Td>
                          <div className="flex flex-wrap items-center gap-2">
                            {m.awaitingConfirmation && confirm && (
                              <form action={confirm(m.id)}>
                                <SubmitButton
                                  aria-label={t("confirmLabel", { name: m.drugName })}
                                  className="tap-target inline-flex items-center rounded-md bg-primary-700 px-3 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800"
                                >
                                  {t("confirm")}
                                </SubmitButton>
                              </form>
                            )}
                            <Modal
                              trigger={t(m.awaitingConfirmation ? "remove" : "stop")}
                              triggerVariant="danger"
                              title={t(m.awaitingConfirmation ? "removeTitle" : "stopTitle", { name: m.drugName })}
                              formAction={stop(m.id)}
                              submitLabel={t(m.awaitingConfirmation ? "remove" : "stopConfirm")}
                              submitTone="danger"
                            >
                              <p className="mb-4 text-sm text-text-muted">
                                {t(m.awaitingConfirmation ? "removeHint" : "stopHint")}
                              </p>
                              <FormField label={t("stopReason")}>
                                <input type="text" name="reason" maxLength={200} className={inputClasses} />
                              </FormField>
                            </Modal>
                          </div>
                        </Td>
                      )}
                    </Tr>
                  );
                })}
              </Tbody>
            </Table>
          </div>
        )}
      </section>

      {past.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-base font-bold text-text">{t("past")}</h2>
          <TableScroll>
            <Table>
              <Thead>
                <Tr>
                  <Th>{t("columns.medication")}</Th>
                  <Th>{t("columns.schedule")}</Th>
                  <Th>{t("columns.dates")}</Th>
                  <Th>{t("columns.why")}</Th>
                </Tr>
              </Thead>
              <Tbody>
                {past.map((m) => (
                  <Tr key={m.id}>
                    <Td>
                      <div data-medication={m.drugName}>{name(m)}</div>
                    </Td>
                    <Td>
                      <span className="text-sm">{scheduleText(tm, locale, m)}</span>
                    </Td>
                    <Td>
                      <span className="text-sm whitespace-nowrap">
                        {day(m.startDate)} – {day(m.stoppedAt ?? m.endDate!)}
                      </span>
                    </Td>
                    <Td>
                      <span className="text-sm">
                        {m.stoppedAt
                          ? t(m.awaitingConfirmation ? "removedBy" : "stoppedBy", { name: m.stoppedByName ?? "—" })
                          : t(m.awaitingConfirmation ? "neverConfirmed" : "ended")}
                        {m.stopReason && (
                          <span dir="auto" className="block text-xs text-text-muted rtl:text-right">
                            {m.stopReason}
                          </span>
                        )}
                      </span>
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </TableScroll>
        </section>
      )}
    </div>
  );
}
