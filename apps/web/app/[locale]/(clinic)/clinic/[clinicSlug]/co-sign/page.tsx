import { PenLine } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AuditNotice } from "@/components/audit-notice";
import { LiveQueue } from "@/components/live-queue";
import { CosignDecision } from "@/components/notes/cosign-decision";
import { PrescriptionLines } from "@/components/notes/prescription-lines";
import { RepeatedMedicineNote } from "@/components/notes/repeated-medicine";
import { Alert } from "@/components/ui/alert";
import { InitialsAvatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Link } from "@/i18n/navigation";
import { auditNoticeFrom, unlessRefused } from "@/lib/api/audit";
import { listCosignQueue, type QueuedPrescription } from "@/lib/api/clinical";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { formatClinicDateTime, formatClinicDay } from "@/lib/format-time";
import { ageInYears } from "@/lib/patient-display";
import { can } from "@/lib/staff-access";
import { diagnosisTitle } from "@/lib/visit-history";
import { decidePrescriptionAction } from "../../../actions";

/**
 * Prescriptions waiting for a co-sign. The owner reads each one against the
 * patient's allergies and other medicines and decides; whoever wrote it
 * sees their own here, and why one came back.
 */
export default async function CosignQueuePage(props: PageProps<"/[locale]/clinic/[clinicSlug]/co-sign">) {
  const { locale, clinicSlug } = await props.params;
  const notice = auditNoticeFrom((await props.searchParams).audit);
  const [t, tc, tCare, staffCtx] = await Promise.all([
    getTranslations("clinic.cosign"),
    getTranslations("clinic"),
    getTranslations("clinic.patientCare"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) notFound();
  if (!can(staffCtx, "writePrescriptions")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={tc("accessDenied")} />
      </div>
    );
  }
  const { clinicId } = staffCtx;
  const queue = await unlessRefused(listCosignQueue(clinicId));
  const waiting = queue?.prescriptions.filter((p) => !p.returnedAt) ?? [];
  const sentBack = queue?.prescriptions.filter((p) => p.returnedAt) ?? [];
  const isOwner = staffCtx.role === "owner";
  const page = `/clinic/${clinicSlug}/co-sign`;

  const prescription = (p: QueuedPrescription) => {
    const age = ageInYears(p.dob);
    const facts = [
      age !== null && tCare("ageShort", { age }),
      p.gender && tCare(`genderShort.${p.gender}` as "genderShort.male"),
      p.mrn,
    ].filter(Boolean);
    const diagnosis = diagnosisTitle(p);
    return (
      <li key={p.appointmentId} data-cosign={p.patientFullName}>
        <Card padding="lg">
          <div className="flex flex-wrap items-start gap-3">
            <InitialsAvatar name={p.patientFullName} size="sm" />
            <div className="min-w-0 flex-1 basis-56">
              <p className="font-semibold text-text">
                <bdi>{p.patientFullName}</bdi>{" "}
                <span className="text-xs font-normal text-text-muted">{facts.join(" · ")}</span>
              </p>
              <p className="text-xs text-text-muted rtl:leading-loose">
                {t("writtenBy", {
                  name: p.prescribedByName ?? "—",
                  time: formatClinicDateTime(p.writtenAt, locale),
                })}
                {" · "}
                {t("visitOn", { date: formatClinicDay(p.scheduledStart, locale) })}
              </p>
              {diagnosis && (
                <p className="mt-1 text-sm text-text">
                  {t("diagnosis")}: <bdi>{diagnosis}</bdi>
                </p>
              )}
            </div>
            <Link
              href={`/clinic/${clinicSlug}/clinical-notes/${p.appointmentId}`}
              className="tap-target inline-flex items-center rounded-md border border-border-strong bg-surface px-3 py-2 text-sm font-semibold text-text transition hover:bg-surface-muted"
            >
              {t(queue?.canDecide ? "openVisit" : "changeIt")}
            </Link>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-text-muted">
            {t("allergies")}:
            {p.allergies.length > 0 ? (
              p.allergies.map((a) => (
                <Badge key={a} tone="red">
                  {a}
                </Badge>
              ))
            ) : (
              <span>{t("noAllergies")}</span>
            )}
          </div>

          {p.returnedAt && (
            <div className="mt-3">
              <Alert
                tone="warning"
                title={t("returnedBy", {
                  name: p.returnedByName ?? "—",
                  time: formatClinicDateTime(p.returnedAt, locale),
                })}
                description={<bdi className="whitespace-pre-wrap">{p.returnReason}</bdi>}
              />
            </div>
          )}

          <div className="mt-3">
            <PrescriptionLines
              items={p.items}
              warning={(item) => p.allergyWarnings.includes(item.drugName) && t("allergyMatch")}
            />
          </div>
          {p.repeats.length > 0 && (
            <div className="mt-3 flex flex-col gap-2">
              {p.repeats.map((r) => (
                <RepeatedMedicineNote key={`${r.drugName}|${r.other.name}|${r.other.source}`} repeat={r} />
              ))}
            </div>
          )}

          {queue?.canDecide && (
            <div className="mt-4">
              <CosignDecision
                // New lines are a new decision: an old error doesn't stay.
                key={p.items.map((i) => i.id).join()}
                patientName={p.patientFullName}
                decide={decidePrescriptionAction.bind(
                  null,
                  locale,
                  clinicSlug,
                  clinicId,
                  p.appointmentId,
                  p.items.map((i) => i.id),
                  page,
                )}
              />
            </div>
          )}
        </Card>
      </li>
    );
  };

  return (
    <div className="max-w-4xl">
      <PageHeader
        icon={PenLine}
        kicker={staffCtx.clinicName}
        title={t("pageHeading")}
        description={t(isOwner ? "pagePromptOwner" : "pagePrompt")}
      />
      {notice && <AuditNotice kind={notice} />}
      {!queue && <AuditNotice kind="refused" />}
      {queue && queue.prescriptions.length === 0 && (
        <EmptyState icon={PenLine} title={t("empty")} description={t(isOwner ? "emptyOwner" : "emptyOwn")} />
      )}
      {[
        // Theirs to fix comes first for whoever wrote them.
        ...(isOwner ? [] : [{ heading: t("sentBackHeading", { count: sentBack.length }), items: sentBack }]),
        { heading: t("waitingHeading", { count: waiting.length }), items: waiting },
        ...(isOwner ? [{ heading: t("sentBackHeading", { count: sentBack.length }), items: sentBack }] : []),
      ]
        .filter((section) => section.items.length > 0)
        .map((section) => (
          <section key={section.heading} className="mb-8">
            <h2 className="mb-3 text-base font-bold text-text">{section.heading}</h2>
            <ul className="flex flex-col gap-4">{section.items.map(prescription)}</ul>
          </section>
        ))}
      <LiveQueue branchId={clinicId} />
    </div>
  );
}
