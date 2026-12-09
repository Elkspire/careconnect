import { ArrowLeft, CopyCheck } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { listClinicPatients, listDuplicates, type PracticePerson } from "@/lib/api/clinic";
import { formatClinicDate } from "@/lib/format-time";
import { isStaleVitals, STALE_VITALS_DAYS } from "@/lib/patient-display";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { can } from "@/lib/staff-access";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import { DuplicatePairActions, reasonText, recordPath } from "@/components/duplicate-actions";

/**
 * The data check's issues, each to act on: possible duplicates side by side
 * (the same CNIC / B-Form, or the same mobile and date of birth; merge or
 * dismiss), patients missing a CNIC / B-Form, and vitals older than 90
 * days. Anyone who sees the patient list sees this page.
 */
export default async function PatientIssuesPage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/patients/issues">,
) {
  const { locale, clinicSlug } = await props.params;
  const [t, staffCtx] = await Promise.all([getTranslations("clinic"), resolveClinicStaffBySlug(clinicSlug)]);
  if (!staffCtx) notFound();
  if (!can(staffCtx, "viewRecords") && !can(staffCtx, "manageSchedule")) {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={t("accessDenied")} />
      </div>
    );
  }
  const canMerge = can(staffCtx, "manageSchedule") || can(staffCtx, "editRecords");
  const [pairs, everyone] = await Promise.all([
    listDuplicates(staffCtx.clinicId),
    listClinicPatients(staffCtx.clinicId),
  ]);
  const missing = everyone.filter((p) => !p.nationalId);
  const stale = everyone.filter((p) => isStaleVitals(p));
  const personList = (people: typeof everyone, note: (p: (typeof everyone)[number]) => string) => (
    <Card>
      <ul className="flex flex-col">
        {people.map((p) => (
          <li key={`${p.patientId}:${p.familyMemberId ?? ""}`} className="flex flex-wrap items-center gap-3 border-b border-border py-2.5 last:border-b-0">
            <Link href={recordPath(clinicSlug, p)} className="min-w-0 flex-1 font-semibold text-text no-underline hover:text-primary-700">
              {p.fullName} <span className="font-normal text-text-muted">({p.mrn})</span>
            </Link>
            <span className="text-xs text-text-muted">{note(p)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );

  const side = (p: PracticePerson) => (
    <div className="min-w-0 flex-1 rounded-md border border-border p-3">
      <Link href={recordPath(clinicSlug, p)} className="font-semibold text-text no-underline hover:text-primary-700">
        {p.fullName ?? "—"}
      </Link>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-text-muted">{t("duplicates.fields.mrn")}</dt>
        <dd className="text-text">{p.mrn ?? "—"}</dd>
        <dt className="text-text-muted">{t("duplicates.fields.nationalId")}</dt>
        <dd className="text-text">{p.nationalId ?? "—"}</dd>
        <dt className="text-text-muted">{t("duplicates.fields.dob")}</dt>
        <dd className="text-text">{p.dob ?? "—"}</dd>
        <dt className="text-text-muted">{t("duplicates.fields.phone")}</dt>
        <dd className="text-text">{p.phone ?? "—"}</dd>
        <dt className="text-text-muted">{t("duplicates.fields.email")}</dt>
        <dd className="text-text">{p.email ?? "—"}</dd>
      </dl>
    </div>
  );

  return (
    <div className="max-w-4xl">
      <Link
        href={`/clinic/${clinicSlug}/patients`}
        className="inline-flex items-center gap-1.5 text-sm font-medium text-primary-700 hover:text-primary-800"
      >
        <ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
        {t("backToPatients")}
      </Link>
      <div className="mt-4">
        <PageHeader
          icon={CopyCheck}
          kicker={staffCtx.clinicName}
          title={t("patientList.issuesHeading")}
          description={t("patientList.issuesPrompt")}
        />
      </div>
      <h2 className="mb-1 text-base font-bold text-text">{t("duplicates.heading")} ({pairs.length})</h2>
      <p className="mb-3 text-sm text-text-muted">{t("duplicates.prompt")}</p>
      {pairs.length === 0 ? (
        <EmptyState icon={CopyCheck} title={t("duplicates.none")} />
      ) : (
        <div className="flex flex-col gap-4">
          {await Promise.all(
            pairs.map(async (pair) => (
              <Card key={`${pair.a.patientId}:${pair.a.familyMemberId}|${pair.b.patientId}:${pair.b.familyMemberId}`} padding="lg">
                <p className="mb-3 text-sm font-semibold text-warning-fg">{await reasonText(pair.reasons)}</p>
                <div className="flex flex-col gap-3 sm:flex-row">
                  {side(pair.a)}
                  {side(pair.b)}
                </div>
                {canMerge && (
                  <div className="mt-3">
                    <DuplicatePairActions locale={locale} clinicSlug={clinicSlug} clinicId={staffCtx.clinicId} a={pair.a} b={pair.b} />
                  </div>
                )}
              </Card>
            )),
          )}
        </div>
      )}

      <h2 className="mb-1 mt-8 text-base font-bold text-text">
        {t("patientList.missingHeading")} ({missing.length})
      </h2>
      <p className="mb-3 text-sm text-text-muted">{t("patientList.missingPrompt")}</p>
      {missing.length === 0 ? (
        <EmptyState icon={CopyCheck} title={t("patientList.noneMissing")} />
      ) : (
        personList(missing, (p) => (p.lastVisit ? t("patientList.lastSeen", { date: formatClinicDate(p.lastVisit, locale) }) : t("patientList.notSeenYet")))
      )}

      <h2 className="mb-1 mt-8 text-base font-bold text-text">
        {t("patientList.staleHeading", { days: STALE_VITALS_DAYS })} ({stale.length})
      </h2>
      <p className="mb-3 text-sm text-text-muted">{t("patientList.stalePrompt")}</p>
      {stale.length === 0 ? (
        <EmptyState icon={CopyCheck} title={t("patientList.noneStale")} />
      ) : (
        personList(stale, (p) => t("patientList.vitalsOn", { date: formatClinicDate(p.vitalsRecordedAt!, locale) }))
      )}
    </div>
  );
}
