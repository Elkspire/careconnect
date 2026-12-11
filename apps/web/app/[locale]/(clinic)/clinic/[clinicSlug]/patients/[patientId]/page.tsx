import { notFound } from "next/navigation";
import { auditNoticeFrom } from "@/lib/api/audit";
import { getClinicPatientDetail } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { PatientRecord, RECORD_TABS } from "@/components/record/patient-record";

export default async function ClinicPatientDetailPage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/patients/[patientId]">,
) {
  const [{ locale, clinicSlug, patientId }, { audit, tab }] = await Promise.all([
    props.params,
    props.searchParams,
  ]);
  const staffCtx = await resolveClinicStaffBySlug(clinicSlug);
  if (!staffCtx) {
    notFound();
  }
  const detail = await getClinicPatientDetail(staffCtx.clinicId, patientId).catch(() => null);
  if (!detail) {
    notFound();
  }
  return (
    <PatientRecord
      locale={locale}
      clinicSlug={clinicSlug}
      staffCtx={staffCtx}
      detail={detail}
      patientId={patientId}
      tab={RECORD_TABS.find((key) => key === tab) ?? "overview"}
      notice={auditNoticeFrom(audit)}
    />
  );
}
