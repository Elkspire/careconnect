import { notFound } from "next/navigation";
import { auditNoticeFrom } from "@/lib/api/audit";
import { getClinicFamilyMemberDetail } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { PatientRecord, RECORD_TABS } from "@/components/record/patient-record";

export default async function ClinicFamilyMemberDetailPage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/patients/[patientId]/family/[familyMemberId]">,
) {
  const [{ locale, clinicSlug, patientId, familyMemberId }, { audit, tab }] = await Promise.all([
    props.params,
    props.searchParams,
  ]);
  const staffCtx = await resolveClinicStaffBySlug(clinicSlug);
  if (!staffCtx) {
    notFound();
  }
  const detail = await getClinicFamilyMemberDetail(staffCtx.clinicId, patientId, familyMemberId).catch(() => null);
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
