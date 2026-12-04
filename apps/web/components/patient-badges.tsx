import { getTranslations } from "next-intl/server";
import type { PatientAcuity, PatientStatus } from "@careconnect/shared-types";
import { Badge } from "@/components/ui/badge";
import { ACUITY_TONE, STATUS_TONE } from "@/lib/patient-display";

/** "High acuity" etc.; nothing when no acuity is set. */
export async function AcuityBadge({ acuity, short = false }: { acuity: PatientAcuity | null; short?: boolean }) {
  if (!acuity) return null;
  const t = await getTranslations("clinic.patientCare");
  return (
    <Badge tone={ACUITY_TONE[acuity]} dot>
      {short ? t(`acuity.${acuity}`) : t(`acuityBadge.${acuity}`)}
    </Badge>
  );
}

export async function PatientStatusBadge({ status }: { status: PatientStatus }) {
  const t = await getTranslations("clinic.patientCare");
  return <Badge tone={STATUS_TONE[status]}>{t(`status.${status}`)}</Badge>;
}
