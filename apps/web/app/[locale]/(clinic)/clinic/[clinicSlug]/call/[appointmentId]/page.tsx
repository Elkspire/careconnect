import { Video } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { PageHeader } from "@/components/ui/page-header";
import { CallRoom } from "@/components/call/call-room";

/**
 * The doctor's side of a video or audio visit. Only the visit's own doctor
 * gets a token (the API checks); the record opens in another tab.
 */
export default async function DoctorCallPage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/call/[appointmentId]">,
) {
  const { clinicSlug, appointmentId } = await props.params;
  const [t, staffCtx] = await Promise.all([getTranslations("call"), resolveClinicStaffBySlug(clinicSlug)]);
  if (!staffCtx) notFound();
  return (
    <div>
      <PageHeader icon={Video} kicker={staffCtx.clinicName} title={t("heading")} />
      <CallRoom
        appointmentId={appointmentId}
        backHref={`/clinic/${clinicSlug}/dashboard`}
        backLabel={t("backToDashboard")}
        clinicSlug={clinicSlug}
      />
    </div>
  );
}
