"use client";

import { FileCheck2, Hourglass, ShieldCheck } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { CLAIM_STATUS, type ClaimStatus } from "@careconnect/shared-types";
import type { FormResult } from "@/lib/form-result";
import type { Claim } from "@/lib/api/billing";
import { billingNumber } from "@/lib/billing-number";
import { formatFee } from "@/lib/format-fee";
import { formatClinicDate, formatClinicDateTime } from "@/lib/format-time";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { KpiCard, KpiGrid } from "@/components/ui/kpi-card";
import { Modal } from "@/components/ui/overlay";
import { Table, TableScroll, Tbody, Td, Th, Thead, Tr } from "@/components/ui/table";

export const CLAIM_TONE: Record<ClaimStatus, BadgeTone> = {
  submitted: "blue",
  in_review: "purple",
  query_raised: "orange",
  approved: "teal",
  rejected: "red",
  paid: "green",
};
/** Still waiting on the payer. */
const OPEN: readonly ClaimStatus[] = ["submitted", "in_review", "query_raised", "approved"];

const field =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const label = "mb-1.5 block text-xs font-semibold text-text-label";
const pillBase = "tap-target inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium transition";
const pill = `${pillBase} border-border-strong bg-surface text-text hover:border-primary-500`;
const pillOn = `${pillBase} border-primary-700 bg-primary-700 text-text-on-primary`;

/**
 * The desk's insurance claims: one per visit billed to a payer, from
 * submitted to paid, each step kept with a note.
 */
export function ClaimsBoard({
  claims,
  update,
}: {
  claims: Claim[];
  update: (claimId: string, formData: FormData) => Promise<FormResult>;
}) {
  const t = useTranslations("billing.claims");
  const tPayer = useTranslations("clinic.patientCare.payers");
  const locale = useLocale();
  const rs = (n: number) => formatFee(n, locale);
  const [filter, setFilter] = useState<ClaimStatus | "all">("all");
  const [editing, setEditing] = useState<Claim | null>(null);

  const open = claims.filter((c) => OPEN.includes(c.status));
  const awaited = open.reduce((sum, c) => sum + (c.approvedAmount ?? c.amount), 0);
  const shown = filter === "all" ? claims : claims.filter((c) => c.status === filter);
  const count = (s: ClaimStatus) => claims.filter((c) => c.status === s).length;

  if (claims.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-surface">
        <EmptyState icon={ShieldCheck} title={t("none")} description={t("noneHint")} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <KpiGrid>
        <KpiCard label={t("open")} value={open.length} icon={Hourglass} />
        <KpiCard label={t("awaited")} value={rs(awaited)} icon={FileCheck2} />
      </KpiGrid>

      <div role="group" aria-label={t("status")} className="flex flex-wrap gap-1.5">
        <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")} className={filter === "all" ? pillOn : pill}>
          {t("all")} · {claims.length}
        </button>
        {CLAIM_STATUS.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={filter === s}
            onClick={() => setFilter(s)}
            className={filter === s ? pillOn : pill}
          >
            {t(`statuses.${s}`)} · {count(s)}
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <p className="rounded-lg bg-surface-muted px-3 py-6 text-center text-sm text-text-muted">{t("noneFiltered")}</p>
      ) : (
        <TableScroll>
          <Table>
            <Thead>
              <tr>
                <Th>{t("claim")}</Th>
                <Th>{t("patient")}</Th>
                <Th>{t("payer")}</Th>
                <Th>{t("visit")}</Th>
                <Th>{t("amount")}</Th>
                <Th>{t("approved")}</Th>
                <Th>{t("status")}</Th>
                <Th>
                  <span className="sr-only">{t("actions")}</span>
                </Th>
              </tr>
            </Thead>
            <Tbody>
              {shown.map((c) => (
                <Tr key={c.id}>
                  <Td>
                    <b dir="ltr" className="font-mono text-xs">
                      {billingNumber("CLM", c.number)}
                    </b>
                    <span dir="ltr" className="block font-mono text-xs text-text-muted">
                      {billingNumber("INV", c.invoiceNumber)}
                    </span>
                  </Td>
                  <Td>
                    <span dir="auto" className="block font-semibold">
                      {c.patientFullName}
                    </span>
                    <span dir="ltr" className="text-xs text-text-muted">
                      {c.patientMrn}
                    </span>
                  </Td>
                  <Td>{tPayer(c.payer)}</Td>
                  <Td>
                    <span className="block whitespace-nowrap">{formatClinicDate(c.visitAt, locale)}</span>
                    <span dir="auto" className="text-xs text-text-muted">
                      {c.practitionerFullName}
                    </span>
                  </Td>
                  <Td>
                    <b className="whitespace-nowrap">{rs(c.amount)}</b>
                  </Td>
                  <Td>
                    <span className="whitespace-nowrap">{c.approvedAmount == null ? "—" : rs(c.approvedAmount)}</span>
                    {c.payerReference && (
                      <span dir="ltr" className="block text-xs text-text-muted">
                        {c.payerReference}
                      </span>
                    )}
                  </Td>
                  <Td>
                    <Badge tone={CLAIM_TONE[c.status]} dot>
                      {t(`statuses.${c.status}`)}
                    </Badge>
                  </Td>
                  <Td>
                    <button
                      type="button"
                      onClick={() => setEditing(c)}
                      aria-label={t("updateClaim", { number: billingNumber("CLM", c.number) })}
                      className="tap-target rounded-md border border-border-strong px-3 py-1.5 text-sm font-semibold text-text hover:bg-surface-muted"
                    >
                      {t("update")}
                    </button>
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </TableScroll>
      )}

      {editing && (
        <ClaimDialog key={editing.id} claim={editing} onClose={() => setEditing(null)} update={update} />
      )}
    </div>
  );
}

function ClaimDialog({
  claim,
  onClose,
  update,
}: {
  claim: Claim;
  onClose: () => void;
  update: (claimId: string, formData: FormData) => Promise<FormResult>;
}) {
  const t = useTranslations("billing.claims");
  const tPayer = useTranslations("clinic.patientCare.payers");
  const locale = useLocale();
  const rs = (n: number) => formatFee(n, locale);
  const [status, setStatus] = useState<ClaimStatus>(claim.status);
  const needsAmount = status === "approved" || status === "paid";
  const needsNote = status === "query_raised" || status === "rejected";

  return (
    <Modal
      open
      onClose={onClose}
      title={t("updateClaim", { number: billingNumber("CLM", claim.number) })}
      description={`${claim.patientFullName} · ${tPayer(claim.payer)} · ${rs(claim.amount)}`}
      formAction={(formData) => update(claim.id, formData)}
      submitLabel={t("save")}
    >
      <div className="flex flex-col gap-4">
        <div>
          <label htmlFor="claim-status" className={label}>
            {t("newStatus")}
          </label>
          <select
            id="claim-status"
            name="status"
            value={status}
            onChange={(e) => setStatus(e.target.value as ClaimStatus)}
            className={field}
          >
            {CLAIM_STATUS.map((s) => (
              <option key={s} value={s}>
                {t(`statuses.${s}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="claim-approved" className={label}>
              {t("approvedAmount")}
            </label>
            <input
              id="claim-approved"
              name="approvedAmount"
              inputMode="numeric"
              autoComplete="off"
              dir="ltr"
              required={needsAmount}
              defaultValue={claim.approvedAmount ?? ""}
              placeholder={String(claim.amount)}
              className={field}
            />
          </div>
          <div>
            <label htmlFor="claim-reference" className={label}>
              {t("payerReference")}
            </label>
            <input
              id="claim-reference"
              name="payerReference"
              autoComplete="off"
              dir="ltr"
              maxLength={60}
              defaultValue={claim.payerReference ?? ""}
              className={field}
            />
          </div>
        </div>
        <div>
          <label htmlFor="claim-note" className={label}>
            {t("note")}
          </label>
          <textarea
            id="claim-note"
            name="note"
            rows={2}
            maxLength={500}
            required={needsNote}
            aria-describedby="claim-note-hint"
            className={field}
          />
          <p id="claim-note-hint" className="mt-1 text-xs text-text-muted">
            {t("noteHint")}
          </p>
        </div>

        <section aria-labelledby="claim-history">
          <h3 id="claim-history" className={label}>
            {t("history")}
          </h3>
          <ol className="flex flex-col gap-2 border-s-2 border-border ps-4">
            {claim.history.map((h, i) => (
              <li key={i} className="text-sm">
                <span className="flex flex-wrap items-center gap-2">
                  <Badge tone={CLAIM_TONE[h.status]}>{t(`statuses.${h.status}`)}</Badge>
                  <span className="text-xs text-text-muted">{formatClinicDateTime(h.createdAt, locale)}</span>
                </span>
                {h.note && (
                  <p dir="auto" className="mt-1 text-text">
                    {h.note}
                  </p>
                )}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </Modal>
  );
}
