import { ArrowLeft, CopyCheck } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { listDuplicates, type PracticePerson } from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { can } from "@/lib/staff-access";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import { DuplicatePairActions, reasonText, recordPath } from "@/components/duplicate-actions";

/**
 * Every possible duplicate at the practice, side by side: the same CNIC /
 * B-Form, or the same mobile and date of birth. Merge (keeping one) or
 * dismiss each pair; anyone who sees the patient list sees this page.
 */
export default async function DuplicatesPage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/patients/duplicates">,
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
  const pairs = await listDuplicates(staffCtx.clinicId);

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
          title={t("duplicates.heading")}
          description={t("duplicates.prompt")}
        />
      </div>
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
    </div>
  );
}
