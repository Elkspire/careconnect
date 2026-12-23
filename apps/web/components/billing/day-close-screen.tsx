"use client";

import { CheckCircle2, Hourglass, TriangleAlert, UserCheck, UserX, Wallet } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { PAYMENT_METHOD } from "@careconnect/shared-types";
import { Link } from "@/i18n/navigation";
import type { FormResult } from "@/lib/form-result";
import type { Claim, DayClose } from "@/lib/api/billing";
import { billingNumber } from "@/lib/billing-number";
import { formatFee } from "@/lib/format-fee";
import { formatClinicDay, formatClinicTime } from "@/lib/format-time";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { KpiCard, KpiGrid } from "@/components/ui/kpi-card";
import { Modal } from "@/components/ui/overlay";
import { Table, TableScroll, Tbody, Td, Th, Thead, Tr } from "@/components/ui/table";
import { CLAIM_TONE } from "./claims-board";

const card = "flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-surface p-5";
const row = "flex items-baseline justify-between gap-3 text-sm";
const field =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const label = "mb-1.5 block text-xs font-semibold text-text-label";

/** The newest few; the rest are on the Claims page. */
const CLAIMS_SHOWN = 5;

/** Noon in Pakistan, so the day prints as itself in any time zone. */
const dayAt = (date: string) => `${date}T12:00:00+05:00`;

/**
 * Closing the day at the desk: collections by method, the drawer's
 * expected cash, what was counted, and the difference. Earlier closes
 * below, and any day that was never closed.
 */
export function DayCloseScreen({
  day,
  openClaims,
  basePath,
  claimsPath,
  close,
  reopen,
}: {
  day: DayClose;
  /** Claims still waiting on a payer, newest first. */
  openClaims: Claim[];
  basePath: string;
  claimsPath: string;
  close: (
    count: { date: string; expectedCash: number; countedCash: number },
    formData: FormData,
  ) => Promise<FormResult>;
  /** The owner's only. */
  reopen: (() => Promise<FormResult>) | null;
}) {
  const t = useTranslations("billing.dayClose");
  const tMethod = useTranslations("billing.methods");
  const tClaims = useTranslations("billing.claims");
  const tPayer = useTranslations("clinic.patientCare.payers");
  const locale = useLocale();
  const rs = (n: number) => formatFee(n, locale);
  const [typed, setTyped] = useState("");
  const [confirming, setConfirming] = useState(false);

  // Whole rupees: anything after a decimal point is dropped.
  const digits = typed.split(".")[0]!.replace(/\D/g, "");
  const counted = day.close ? day.close.countedCash : digits === "" ? null : Number(digits);
  const dayName = formatClinicDay(dayAt(day.date), locale);
  const forgotten = day.notClosed.filter((d) => d !== day.date);

  return (
    <div className="flex flex-col gap-4">
      {!day.isToday && (
        <p className="flex flex-wrap items-center gap-x-3 text-sm">
          <b>{t("showing", { day: dayName })}</b>
          <Link href={basePath} className="font-semibold text-primary-700 underline">
            {t("backToToday")}
          </Link>
        </p>
      )}
      {day.close && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-success-bg px-4 py-3 text-sm text-success-fg">
          <p role="status" className="flex items-center gap-2 font-semibold">
            <CheckCircle2 aria-hidden className="size-5 shrink-0" />
            <span dir="auto">
              {t("closedBy", {
                name: day.close.closedByName ?? "—",
                day: formatClinicDay(day.close.closedAt, locale),
                time: formatClinicTime(day.close.closedAt, locale),
              })}
            </span>
          </p>
          {reopen && (
            <Modal
              trigger={t("reopen")}
              triggerVariant="secondary"
              title={t("reopenTitle", { day: dayName })}
              description={t("reopenHint")}
              formAction={reopen}
              submitLabel={t("reopen")}
            >
              {null}
            </Modal>
          )}
        </div>
      )}
      {forgotten.length > 0 && (
        <Alert
          tone="warning"
          title={t("notClosed")}
          description={
            <span className="flex flex-wrap gap-x-4 gap-y-1">
              {forgotten.map((d) => (
                <Link key={d} href={`${basePath}?date=${d}`} className="font-semibold underline">
                  {formatClinicDay(dayAt(d), locale)}
                </Link>
              ))}
            </span>
          }
        />
      )}

      <KpiGrid>
        <KpiCard label={t("collected")} value={rs(day.collected)} icon={Wallet} />
        <KpiCard label={t("seen")} value={day.seen} icon={UserCheck} />
        <KpiCard label={t("noShows")} value={day.noShows} icon={UserX} />
        {day.isToday && <KpiCard label={t("stillToPay")} value={day.stillToPay} icon={Hourglass} />}
      </KpiGrid>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <section aria-labelledby="by-method" className={card}>
          <h2 id="by-method" className="text-base font-bold text-text">
            {t("byMethod")}
          </h2>
          <dl className="flex flex-col">
            {PAYMENT_METHOD.map((m) => (
              <div key={m} className={`${row} border-b border-border py-2`}>
                <dt>{tMethod(m)}</dt>
                <dd className="font-semibold">{rs(day.byMethod[m])}</dd>
              </div>
            ))}
            <div className={`${row} pt-3`}>
              <dt className="text-base font-bold">{t("total")}</dt>
              <dd className="text-lg font-bold">{rs(day.collected)}</dd>
            </div>
            {day.refunded > 0 && (
              <>
                <div className={`${row} pt-2`}>
                  <dt>{t("refunded")}</dt>
                  <dd className="font-semibold">− {rs(day.refunded)}</dd>
                </div>
                <div className={`${row} pt-2`}>
                  <dt className="font-bold">{t("net")}</dt>
                  <dd className="font-bold">{rs(day.collected - day.refunded)}</dd>
                </div>
              </>
            )}
          </dl>
          {day.claimed > 0 && (
            <p className="rounded-md bg-surface-muted px-3 py-2 text-sm text-text-muted">
              {t("claimed", { amount: rs(day.claimed) })}
            </p>
          )}
          {day.paidOnline > 0 && (
            <p className="rounded-md bg-surface-muted px-3 py-2 text-sm text-text-muted" data-testid="paid-online">
              {t("paidOnline", { amount: rs(day.paidOnline) })}
            </p>
          )}
          {day.refundedOnline > 0 && (
            <p className="rounded-md bg-surface-muted px-3 py-2 text-sm text-text-muted">
              {t("refundedOnline", { amount: rs(day.refundedOnline) })}
            </p>
          )}
        </section>

        <section aria-labelledby="drawer" className={card}>
          <h2 id="drawer" className="text-base font-bold text-text">
            {t("drawer")}
          </h2>
          <dl className="flex flex-col gap-2">
            <div className={row}>
              <dt>{t("openingFloat")}</dt>
              <dd className="font-semibold">{rs(day.openingFloat)}</dd>
            </div>
            <div className={row}>
              <dt>{t("cashPayments")}</dt>
              <dd className="font-semibold">{rs(day.cashPayments)}</dd>
            </div>
            {day.cashRefunds > 0 && (
              <div className={row}>
                <dt>{t("cashRefunds")}</dt>
                <dd className="font-semibold">− {rs(day.cashRefunds)}</dd>
              </div>
            )}
            <div className={`${row} border-t border-border pt-2`}>
              <dt className="text-base font-bold">{t("expected")}</dt>
              <dd className="text-lg font-bold" data-testid="expected">
                {rs(day.expectedCash)}
              </dd>
            </div>
            {day.close && (
              <div className={row}>
                <dt className="text-base font-bold">{t("counted")}</dt>
                <dd className="text-lg font-bold">{rs(day.close.countedCash)}</dd>
              </div>
            )}
          </dl>
          {!day.close && (
            <div>
              <label htmlFor="counted-cash" className={label}>
                {t("counted")}
              </label>
              <input
                id="counted-cash"
                inputMode="numeric"
                autoComplete="off"
                dir="ltr"
                maxLength={12}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                aria-describedby="counted-hint"
                className={field}
              />
              <p id="counted-hint" className="mt-1 text-xs text-text-muted">
                {t("countedHint")}
              </p>
            </div>
          )}
          <div aria-live="polite">
            {counted !== null && <Difference counted={counted} expected={day.expectedCash} />}
          </div>
          {day.close?.note && (
            <p dir="auto" className="rounded-md bg-surface-muted px-3 py-2 text-sm text-text">
              {day.close.note}
            </p>
          )}
          {!day.close && day.waitingRequests > 0 && (
            <p className="rounded-md bg-warning-bg px-3 py-2 text-sm text-warning-fg">
              {t("requestsWaiting", { count: day.waitingRequests })}
            </p>
          )}
          {!day.close && (
            <button
              type="button"
              disabled={counted === null || day.waitingRequests > 0}
              onClick={() => setConfirming(true)}
              className="tap-target rounded-lg bg-primary-700 px-4 py-3 text-base font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:opacity-50"
            >
              {t("closeDay")}
            </button>
          )}
        </section>
      </div>

      {counted !== null && !day.close && (
        <Modal
          open={confirming}
          onClose={() => setConfirming(false)}
          title={t("confirmTitle", { day: dayName })}
          description={t("confirmHint")}
          formAction={(formData) =>
            close({ date: day.date, expectedCash: day.expectedCash, countedCash: counted }, formData)
          }
          submitLabel={t("closeDay")}
        >
          <div className="flex flex-col gap-4">
            {day.stillToPay > 0 && (
              <p className="rounded-md bg-warning-bg px-3 py-2 text-sm text-warning-fg">
                {t("unpaidWarning", { count: day.stillToPay })}
              </p>
            )}
            <Difference counted={counted} expected={day.expectedCash} />
            <div>
              <label htmlFor="close-note" className={label}>
                {t("note")}
              </label>
              <textarea
                id="close-note"
                name="note"
                rows={3}
                maxLength={500}
                dir="auto"
                placeholder={t("notePlaceholder")}
                className={field}
              />
            </div>
          </div>
        </Modal>
      )}

      {openClaims.length > 0 && (
        <section aria-labelledby="open-claims" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 id="open-claims" className="text-base font-bold text-text">
              {tClaims("open")} · {openClaims.length}
            </h2>
            <Link href={claimsPath} className="text-sm font-semibold text-primary-700 underline">
              {t("allClaims")}
            </Link>
          </div>
          <TableScroll>
            <Table>
              <Thead>
                <tr>
                  <Th>{tClaims("claim")}</Th>
                  <Th>{tClaims("patient")}</Th>
                  <Th>{tClaims("payer")}</Th>
                  <Th>{tClaims("amount")}</Th>
                  <Th>{tClaims("status")}</Th>
                </tr>
              </Thead>
              <Tbody>
                {openClaims.slice(0, CLAIMS_SHOWN).map((c) => (
                  <Tr key={c.id}>
                    <Td>
                      <b dir="ltr" className="font-mono text-xs">
                        {billingNumber("CLM", c.number)}
                      </b>
                    </Td>
                    <Td>
                      <span dir="auto">{c.patientFullName}</span>
                    </Td>
                    <Td>{tPayer(c.payer)}</Td>
                    <Td>{rs(c.amount)}</Td>
                    <Td>
                      <Badge tone={CLAIM_TONE[c.status]}>{tClaims(`statuses.${c.status}`)}</Badge>
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </TableScroll>
        </section>
      )}

      <section aria-labelledby="close-history" className="flex flex-col gap-3">
        <h2 id="close-history" className="text-base font-bold text-text">
          {t("history")}
        </h2>
        {day.history.length === 0 ? (
          <p className="rounded-lg bg-surface-muted px-3 py-5 text-center text-sm text-text-muted">{t("noHistory")}</p>
        ) : (
          <TableScroll>
            <Table>
              <Thead>
                <tr>
                  <Th>{t("day")}</Th>
                  <Th>{t("expected")}</Th>
                  <Th>{t("counted")}</Th>
                  <Th>{t("difference")}</Th>
                  <Th>{t("noteColumn")}</Th>
                  <Th>{t("closedByColumn")}</Th>
                </tr>
              </Thead>
              <Tbody>
                {day.history.map((c) => {
                  const diff = c.countedCash - c.expectedCash;
                  return (
                    <Tr key={c.date}>
                      <Td>
                        <Link
                          href={`${basePath}?date=${c.date}`}
                          className="whitespace-nowrap font-semibold text-primary-700 underline"
                        >
                          {formatClinicDay(dayAt(c.date), locale)}
                        </Link>
                      </Td>
                      <Td>{rs(c.expectedCash)}</Td>
                      <Td>{rs(c.countedCash)}</Td>
                      <Td>
                        <b className={`whitespace-nowrap ${diff === 0 ? "text-success-fg" : "text-danger-fg"}`}>
                          {diff === 0 ? t("balanced") : t(diff > 0 ? "over" : "short", { amount: rs(Math.abs(diff)) })}
                        </b>
                      </Td>
                      <Td>
                        <span dir="auto">{c.note ?? "—"}</span>
                      </Td>
                      <Td>
                        <span dir="auto">{c.closedByName ?? "—"}</span>
                      </Td>
                    </Tr>
                  );
                })}
              </Tbody>
            </Table>
          </TableScroll>
        )}
      </section>
    </div>
  );
}

function Difference({ counted, expected }: { counted: number; expected: number }) {
  const t = useTranslations("billing.dayClose");
  const locale = useLocale();
  const diff = counted - expected;
  const Icon = diff === 0 ? CheckCircle2 : TriangleAlert;
  return (
    <p
      className={`flex items-center gap-2 rounded-lg px-4 py-3 font-bold ${diff === 0 ? "bg-success-bg text-success-fg" : "bg-danger-bg text-danger-fg"}`}
    >
      <Icon aria-hidden className="size-5 shrink-0" />
      {diff === 0 ? t("balanced") : t(diff > 0 ? "over" : "short", { amount: formatFee(Math.abs(diff), locale) })}
    </p>
  );
}
