import { BellRing, SlidersHorizontal } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AuditNotice } from "@/components/audit-notice";
import { LiveQueue } from "@/components/live-queue";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { AlertLines, VitalAlerts } from "@/components/vital-alerts";
import { Link } from "@/i18n/navigation";
import { unlessRefused } from "@/lib/api/audit";
import { listAcknowledgedAlerts, listVitalAlerts } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { formatClinicDateTime } from "@/lib/format-time";
import { recordPath } from "@/lib/record-path";
import { can } from "@/lib/staff-access";

/** Every open alert, and who acknowledged the last month's and what they did. */
export default async function AlertsPage(props: PageProps<"/[locale]/clinic/[clinicSlug]/alerts">) {
  const { locale, clinicSlug } = await props.params;
  const [t, tc, staffCtx] = await Promise.all([
    getTranslations("clinic.alerts"),
    getTranslations("clinic"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) notFound();
  if (!can(staffCtx, "editRecords")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={tc("accessDenied")} />
      </div>
    );
  }
  const { clinicId } = staffCtx;
  const alerts = await unlessRefused(Promise.all([listVitalAlerts(clinicId), listAcknowledgedAlerts(clinicId)]));
  const [open, acknowledged] = alerts ?? [[], []];

  return (
    <div className="max-w-4xl">
      <PageHeader
        icon={BellRing}
        kicker={staffCtx.clinicName}
        title={t("heading")}
        actions={
          staffCtx.role === "owner" && (
            <Link
              href={`/clinic/${clinicSlug}/alerts/rules`}
              className="tap-target inline-flex items-center gap-2 rounded-md border border-border-strong bg-surface px-4 py-2 text-sm font-semibold text-text no-underline transition hover:bg-surface-muted"
            >
              <SlidersHorizontal aria-hidden className="size-4" />
              {t("editRules")}
            </Link>
          )
        }
      />
      {!alerts && <AuditNotice kind="refused" />}
      {alerts && open.length === 0 && <EmptyState icon={BellRing} title={t("none")} description={t("subtitle")} />}
      <VitalAlerts locale={locale} clinicSlug={clinicSlug} clinicId={clinicId} alerts={open} />

      {acknowledged.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-3 text-base font-bold text-text">{t("acknowledgedHeading")}</h2>
          <Card>
            <ul className="divide-y divide-border">
              {acknowledged.map((alert) => (
                <li key={alert.id} data-acknowledged={alert.fullName} className="py-3 first:pt-0 last:pb-0">
                  <Link
                    href={recordPath(clinicSlug, {
                      patientId: alert.patientId,
                      familyMemberId: alert.familyMemberId,
                    })}
                    className="font-semibold text-text hover:text-primary-700"
                  >
                    <bdi>{alert.fullName}</bdi>
                  </Link>
                  <AlertLines alert={alert} locale={locale} />
                  <p className="text-xs text-text-muted rtl:leading-loose">
                    {t("acknowledgedBy", {
                      name: alert.acknowledgedByName ?? "—",
                      time: formatClinicDateTime(alert.acknowledgedAt!, locale),
                    })}
                  </p>
                  {alert.acknowledgeNote && (
                    <p dir="auto" className="mt-1 whitespace-pre-wrap text-sm text-text">
                      {alert.acknowledgeNote}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}
      <LiveQueue branchId={clinicId} />
    </div>
  );
}
