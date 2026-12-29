import { TriangleAlert } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { getDeliveryProblems } from "@/lib/api/delivery-problems";
import { deliveryReason } from "@/lib/delivery-reason";
import { can } from "@/lib/staff-access";
import { formatClinicDateTime } from "@/lib/format-time";
import { PageHeader } from "@/components/ui/page-header";
import { Alert } from "@/components/ui/alert";
import { DataTable } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";

/** What didn't reach this clinic's patients in the last 14 days, and why: nothing dropped quietly. */
export default async function DeliveryProblemsPage(props: PageProps<"/[locale]/clinic/[clinicSlug]/delivery-problems">) {
  const { locale, clinicSlug } = await props.params;
  const [t, tClinic, tEvents, staffCtx] = await Promise.all([
    getTranslations("clinic.deliveryProblems"),
    getTranslations("clinic"),
    getTranslations("notifications.events"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) {
    notFound();
  }
  if (!can(staffCtx, "messagePatients")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={tClinic("accessDenied")} />
      </div>
    );
  }

  const { failed, notAttempted } = await getDeliveryProblems(staffCtx.clinicId);
  const what = (eventType: string) => {
    const key = eventType.replaceAll(".", "_") as "appointment_booked";
    return tEvents.has(key) ? tEvents(key) : eventType.replaceAll(/[._]/g, " ");
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={TriangleAlert} kicker={staffCtx.clinicName} title={t("heading")} description={t("prompt")} />
      <DataTable
        caption={t("heading")}
        columns={[
          { key: "when", header: t("when"), sortable: true },
          { key: "patient", header: t("patient"), sortable: true },
          { key: "what", header: t("what") },
          { key: "channel", header: t("channel"), sortable: true },
          { key: "why", header: t("why.heading") },
        ]}
        initialSort={{ key: "when", direction: "descending" }}
        empty={<EmptyState icon={TriangleAlert} title={t("empty")} />}
        rows={failed.map((f) => ({
          key: f.id,
          cells: {
            when: formatClinicDateTime(f.at, locale),
            patient: f.patientName ?? "—",
            what: what(f.eventType),
            channel: t(`channels.${f.channel}`),
            why: <span title={f.error ?? undefined}>{t(`why.${deliveryReason(f.error)}`)}</span>,
          },
          sortValues: { when: new Date(f.at), patient: f.patientName, channel: f.channel },
        }))}
      />
      {notAttempted > 0 && <p className="text-sm text-text-muted">{t("notAttempted", { count: notAttempted })}</p>}
    </div>
  );
}
