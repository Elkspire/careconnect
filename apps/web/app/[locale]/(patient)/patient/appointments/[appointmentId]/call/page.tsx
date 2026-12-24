import { Video } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui/page-header";
import { CallRoom } from "@/components/call/call-room";
import { callSessionAction } from "@/app/[locale]/call-actions";

/** The patient's side of a video or audio visit. Whether they may join is the API's to say. */
export default async function PatientCallPage(
  props: PageProps<"/[locale]/patient/appointments/[appointmentId]/call">,
) {
  const { appointmentId } = await props.params;
  const [t, tPatient] = await Promise.all([getTranslations("call"), getTranslations("patient")]);
  return (
    <div>
      <PageHeader icon={Video} kicker="CareConnect" title={t("heading")} />
      <CallRoom
        join={callSessionAction.bind(null, appointmentId)}
        backHref="/patient/appointments"
        backLabel={tPatient("appointmentsHeading")}
        endedHref={`/patient/visits/${appointmentId}`}
        endedLabel={t("yourVisit")}
      />
    </div>
  );
}
