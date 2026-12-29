import { NotebookPen } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { PageHeader } from "@/components/ui/page-header";
import { Alert } from "@/components/ui/alert";
import { AuditNotice } from "@/components/audit-notice";
import { loadNoteSections } from "@/components/notes/note-sections";
import { auditNoticeFrom } from "@/lib/api/audit";
import { can } from "@/lib/staff-access";

export default async function ClinicalNotePage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/clinical-notes/[appointmentId]">,
) {
  const { locale, clinicSlug, appointmentId } = await props.params;
  const sp = await props.searchParams;
  const notice = auditNoticeFrom(sp.audit);
  const warned = typeof sp.warned === "string" ? sp.warned.split(",").filter(Boolean) : [];
  const [t, staffCtx] = await Promise.all([
    getTranslations("clinic"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) {
    notFound();
  }

  // Server-side check — not just an absent nav link. The API enforces the
  // same permissions (ClinicalController via ClinicRoleGuard); this is a
  // second, independent check so the page never even fetches clinical
  // data for someone without viewRecords.
  if (!can(staffCtx, "viewRecords")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={t("accessDenied")} />
      </div>
    );
  }

  const allergyWarning = warned.length > 0 && (
    <div role="alert" className="my-4">
      <Alert
        tone="danger"
        title={t("allergyWarningTitle")}
        description={t("allergyWarningBody", { drugs: warned.join(", ") })}
      />
    </div>
  );

  const sections = await loadNoteSections({
    locale,
    clinicSlug,
    staffCtx,
    appointmentId,
    path: `/clinic/${clinicSlug}/clinical-notes/${appointmentId}`,
  });
  if (!sections) {
    // No form either: an empty one would overwrite a note we can't see.
    return (
      <div className="max-w-2xl">
        <PageHeader icon={NotebookPen} kicker="CareConnect" title={t("notesHeading")} />
        {allergyWarning}
        {notice === "saved" && <AuditNotice kind="saved" />}
        <AuditNotice kind="refused" />
      </div>
    );
  }

  return (
    <div className="max-w-5xl">
      <PageHeader icon={NotebookPen} kicker="CareConnect" title={t("notesHeading")} />

      {notice && <AuditNotice kind={notice} />}

      {sections.allergies}
      {sections.preVisit}
      {sections.vitals}
      {allergyWarning}
      {sections.note}
      {sections.prescription}
      {sections.summary}
      {sections.recordings}
      {sections.transcripts}
    </div>
  );
}
