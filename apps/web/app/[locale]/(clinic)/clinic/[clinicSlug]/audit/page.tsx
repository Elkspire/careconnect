import { ScrollText } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AUDIT_CATEGORY } from "@careconnect/shared-types";
import { listAuditTrail, type AuditTrailEntry } from "@/lib/api/audit-trail";
import { listStaff } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { auditAction, describeDevice } from "@/lib/audit-display";
import { billingNumber } from "@/lib/billing-number";
import { formatFee } from "@/lib/format-fee";
import { formatClinicDateTime } from "@/lib/format-time";
import { Link } from "@/i18n/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { DataTable } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const UUID = /^[0-9a-f-]{36}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The plan's Team & access → Audit trail: every view, change and export of
 * patient data at this branch, and every sign-in, verified device and
 * staff or security change. Owner only; the API enforces the same.
 */
export default async function ClinicAuditPage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/audit">,
) {
  const { locale, clinicSlug } = await props.params;
  const sp = await props.searchParams;
  const one = (key: string) => (typeof sp[key] === "string" ? (sp[key] as string) : undefined);
  const filters = {
    category: AUDIT_CATEGORY.find((c) => c === one("category")),
    actorUserId: UUID.test(one("person") ?? "") ? one("person") : undefined,
    from: DATE.test(one("from") ?? "") ? one("from") : undefined,
    to: DATE.test(one("to") ?? "") ? one("to") : undefined,
    before: UUID.test(one("before") ?? "") ? one("before") : undefined,
  };

  const [t, tMethod, tErrors, staffCtx] = await Promise.all([
    getTranslations("clinic"),
    getTranslations("billing.methods"),
    getTranslations("billing.errors"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) {
    notFound();
  }
  if (staffCtx.role !== "owner") {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={t("accessDenied")} />
      </div>
    );
  }

  const [{ entries, nextBefore }, staff] = await Promise.all([
    listAuditTrail(staffCtx.clinicId, filters),
    listStaff(staffCtx.clinicId),
  ]);

  // Links keep the other filters; changing one starts again from the newest.
  const base = `/clinic/${clinicSlug}/audit`;
  const href = (changes: Record<string, string | undefined>) => {
    const query = new URLSearchParams();
    const next = {
      category: filters.category,
      person: filters.actorUserId,
      from: filters.from,
      to: filters.to,
      ...changes,
    };
    for (const [key, value] of Object.entries(next)) if (value) query.set(key, value);
    return query.size > 0 ? `${base}?${query}` : base;
  };
  const filtered = !!(filters.actorUserId || filters.from || filters.to);

  const roleLabel = (role: unknown) =>
    typeof role === "string" && ["owner", "doctor", "junior_doctor", "nurse", "receptionist", "billing"].includes(role)
      ? t(`roles.${role}` as "roles.owner")
      : role === "patient"
        ? t("audit.patientRole")
        : t("audit.otherRole");

  const recordOf = (entry: AuditTrailEntry): string => {
    const m = entry.metadata;
    switch (entry.resourceType) {
      case "session":
        return entry.action === "delete" ? t("audit.records.pinAttempts") : t("audit.records.session");
      case "screen_lock":
        return t("audit.records.screenLock");
      case "staff_pin":
        return t("audit.records.staffPin");
      case "trusted_device":
        return t("audit.records.trustedDevice");
      case "staff":
      case "second_step": {
        const name = typeof m.fullName === "string" ? m.fullName : "—";
        // An access change (update:staff) carries what it was and what it is now.
        if (m.from && m.to) {
          type Access = { role?: unknown; revokedPermissions?: unknown };
          const from = m.from as Access;
          const to = m.to as Access;
          const roles =
            from.role === to.role ? roleLabel(to.role) : `${roleLabel(from.role)} → ${roleLabel(to.role)}`;
          const revoked = (a: Access) =>
            [...(Array.isArray(a.revokedPermissions) ? a.revokedPermissions : [])].sort().join(",");
          return revoked(from) === revoked(to)
            ? `${name} · ${roles}`
            : `${name} · ${roles} · ${t("audit.records.permissionsChanged")}`;
        }
        return `${name} · ${roleLabel(m.role)}`;
      }
      case "patient_merge":
      case "duplicate_dismissal": {
        const person = (x: unknown) => {
          const p = (x ?? {}) as { fullName?: string; mrn?: string };
          return `${p.fullName ?? "—"} (${p.mrn ?? "—"})`;
        };
        return entry.resourceType === "patient_merge"
          ? t("audit.records.merge", { merged: person(m.merged), kept: person(m.kept) })
          : t("audit.records.notDuplicate", { a: person(m.a), b: person(m.b) });
      }
      case "security_settings": {
        const changed = (m.changed ?? {}) as Record<string, boolean>;
        return Object.entries(changed)
          .map(([key, on]) =>
            t("audit.records.setting", {
              name: t(`security.${key}.label` as "security.autoLockIdle.label"),
              state: on ? t("audit.on") : t("audit.off"),
            }),
          )
          .join("; ");
      }
      case "refund":
      case "refund_refused": {
        const amount = typeof m.amount === "number" ? formatFee(m.amount, locale) : "—";
        const method = typeof m.method === "string" ? tMethod(m.method as "cash") : "—";
        const reason = typeof m.reason === "string" ? m.reason : "";
        const who = entry.patientName ? `${entry.patientName} · ` : "";
        if (entry.resourceType === "refund_refused") {
          const known = typeof m.code === "string" && tErrors.has(m.code as "visit_open");
          return `${who}${t("audit.records.refundRefused", {
            amount,
            method,
            why: known ? tErrors(m.code as "visit_open") : typeof m.message === "string" ? m.message : "—",
          })}`;
        }
        const receipt = typeof m.receiptNumber === "number" ? billingNumber("RCP", m.receiptNumber) : "—";
        const key = m.automatic ? "refundAutomatic" : m.viaGateway ? "refundInApp" : "refund";
        return `${who}${t(`audit.records.${key}`, { amount, method, receipt, reason })}`;
      }
      case "failed_sign_in":
        return t("audit.records.codeLockout", {
          count: typeof m.wrongCodes === "number" ? m.wrongCodes : 5,
          minutes: typeof m.lockedMinutes === "number" ? m.lockedMinutes : 15,
        });
    }
    const what = t(`audit.resources.${entry.resourceType}` as "audit.resources.clinical_note");
    return entry.patientName ? `${entry.patientName} · ${what}` : what;
  };

  return (
    <div>
      <PageHeader
        icon={ScrollText}
        kicker={staffCtx.clinicName}
        title={t("audit.heading")}
        description={t("audit.prompt")}
      />

      <Card padding="lg">
        <nav aria-label={t("audit.filtersLabel")} className="flex flex-wrap gap-2">
          {[undefined, ...AUDIT_CATEGORY].map((category) => {
            const active = filters.category === category;
            return (
              <Link
                key={category ?? "all"}
                href={href({ category })}
                aria-current={active ? "page" : undefined}
                className={`tap-target inline-flex items-center rounded-full border px-4 py-1.5 text-sm font-semibold no-underline transition ${
                  active
                    ? "border-primary-700 bg-primary-700 text-text-on-primary"
                    : "border-border text-text hover:border-primary-500"
                }`}
              >
                {t(`audit.categories.${category ?? "all"}` as "audit.categories.all")}
              </Link>
            );
          })}
        </nav>

        <form method="get" action={base} className="mt-4 grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
          {filters.category && <input type="hidden" name="category" value={filters.category} />}
          <FormField label={t("audit.personLabel")}>
            <select name="person" defaultValue={filters.actorUserId ?? ""} className={inputClasses}>
              <option value="">{t("audit.everyone")}</option>
              {staff.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.fullName ?? member.phone ?? member.email} · {t(`roles.${member.role}` as "roles.owner")}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label={t("audit.fromLabel")}>
            <input type="date" name="from" defaultValue={filters.from} className={inputClasses} />
          </FormField>
          <FormField label={t("audit.toLabel")}>
            <input type="date" name="to" defaultValue={filters.to} className={inputClasses} />
          </FormField>
          <div className="flex gap-2">
            <button
              type="submit"
              className="tap-target rounded-md bg-primary-700 px-4 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800"
            >
              {t("audit.apply")}
            </button>
            {filtered && (
              <Link
                href={href({ person: undefined, from: undefined, to: undefined })}
                className="tap-target inline-flex items-center rounded-md border border-border px-3 py-2 text-sm font-medium text-text no-underline hover:border-primary-500"
              >
                {t("audit.clear")}
              </Link>
            )}
          </div>
        </form>
      </Card>

      <div className="mt-6">
        <DataTable
          caption={t("audit.heading")}
          columns={[
            { key: "time", header: t("audit.columns.time") },
            { key: "user", header: t("audit.columns.user") },
            { key: "action", header: t("audit.columns.action") },
            { key: "record", header: t("audit.columns.record") },
            { key: "device", header: t("audit.columns.device") },
          ]}
          empty={<EmptyState icon={ScrollText} title={t("audit.empty")} />}
          rows={entries.map((entry) => {
            const action = auditAction(entry);
            const device = [describeDevice(entry.userAgent), entry.ip].filter(Boolean).join(" · ");
            return {
              key: entry.id,
              cells: {
                time: (
                  <span className="whitespace-nowrap">{formatClinicDateTime(entry.createdAt, locale)}</span>
                ),
                user: (
                  <>
                    <b className="block font-semibold">{entry.actorName ?? t("audit.unknownUser")}</b>
                    <span className="text-xs text-text-muted">{roleLabel(entry.actorRole)}</span>
                  </>
                ),
                action: <Badge tone={action.tone}>{t(`audit.actions.${action.key}` as "audit.actions.viewed")}</Badge>,
                record: recordOf(entry),
                device: <span className="text-text-muted">{device || "—"}</span>,
              },
            };
          })}
        />
      </div>

      {(filters.before || nextBefore) && (
        <div className="mt-4 flex flex-wrap gap-3">
          {filters.before && (
            <Link href={href({})} className="text-sm font-semibold text-primary-700">
              {t("audit.newest")}
            </Link>
          )}
          {nextBefore && (
            <Link
              href={`${href({})}${href({}).includes("?") ? "&" : "?"}before=${nextBefore}`}
              className="text-sm font-semibold text-primary-700"
            >
              {t("audit.older")}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

