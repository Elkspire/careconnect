import { Video } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { PageHeader } from "@/components/ui/page-header";
import { Alert } from "@/components/ui/alert";
import { DoctorCall } from "@/components/call/doctor-call";
import { loadNoteSections } from "@/components/notes/note-sections";
import { SoapDraftPanel } from "@/components/notes/soap-draft-panel";
import { acceptSoapAction, draftSoapAction } from "@/app/[locale]/(clinic)/soap-draft-actions";
import { getSoapDraft } from "@/lib/api/soap-drafts";
import { unlessRefused } from "@/lib/api/audit";
import { callSessionAction } from "@/app/[locale]/call-actions";
import { can } from "@/lib/staff-access";

/**
 * The doctor's side of a video or audio visit. Only the visit's own doctor
 * gets a token (the API checks). Beside the call: the patient, the lab
 * reports, a drafted note (from the call's transcript) to accept into the
 * note, the note, the prescription and, once the call ends, the visit
 * summary.
 */
export default async function DoctorCallPage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/call/[appointmentId]">,
) {
  const { locale, clinicSlug, appointmentId } = await props.params;
  const sp = await props.searchParams;
  const warned = typeof sp.warned === "string" ? sp.warned.split(",").filter(Boolean) : [];
  const [t, tClinic, staffCtx] = await Promise.all([
    getTranslations("call"),
    getTranslations("clinic"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) notFound();

  const viewRecords = can(staffCtx, "viewRecords");
  const [sections, soapDraft] = await Promise.all([
    viewRecords
      ? loadNoteSections({
          locale,
          clinicSlug,
          staffCtx,
          appointmentId,
          path: `/clinic/${clinicSlug}/call/${appointmentId}`,
        })
      : null,
    viewRecords ? unlessRefused(getSoapDraft(staffCtx.clinicId, appointmentId)) : null,
  ]);
  const unavailable = <Alert tone="warning" title={t("panel.unavailable")} />;

  return (
    <div>
      <PageHeader icon={Video} kicker={staffCtx.clinicName} title={t("heading")} />
      <DoctorCall
        join={callSessionAction.bind(null, appointmentId)}
        clinicSlug={clinicSlug}
        backHref={`/clinic/${clinicSlug}/dashboard`}
        backLabel={t("backToDashboard")}
        panels={
          sections
            ? {
                patient: (
                  <div className="flex flex-col gap-4">
                    {sections.allergies}
                    {sections.preVisit}
                    {sections.vitals}
                  </div>
                ),
                labs: sections.labs ?? <Alert tone="info" title={t("panel.labsAfterNote")} />,
                aiNotes: soapDraft ? (
                  <SoapDraftPanel
                    initial={soapDraft}
                    canEdit={can(staffCtx, "editRecords")}
                    signed={sections.signed}
                    draftAction={draftSoapAction.bind(null, staffCtx.clinicId, appointmentId)}
                    acceptAction={acceptSoapAction.bind(null, staffCtx.clinicId, appointmentId)}
                  />
                ) : (
                  unavailable
                ),
                notes: sections.note,
                prescription: (
                  <>
                    {warned.length > 0 && (
                      <div role="alert" className="mb-4">
                        <Alert
                          tone="danger"
                          title={tClinic("allergyWarningTitle")}
                          description={tClinic("allergyWarningBody", { drugs: warned.join(", ") })}
                        />
                      </div>
                    )}
                    {sections.prescription ?? <Alert tone="info" title={t("panel.noteFirst")} />}
                  </>
                ),
                summary: (
                  <div className="flex flex-col gap-4">
                    {sections.signed ? sections.summary : <Alert tone="info" title={t("panel.signFirst")} />}
                    {sections.recordings}
                    {sections.transcripts}
                  </div>
                ),
              }
            : {
                patient: unavailable,
                labs: unavailable,
                aiNotes: unavailable,
                notes: unavailable,
                prescription: unavailable,
                summary: unavailable,
              }
        }
      />
    </div>
  );
}
