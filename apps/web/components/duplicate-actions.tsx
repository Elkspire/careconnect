import { getTranslations } from "next-intl/server";
import type { DuplicateReason, MergeView, PracticePerson } from "@/lib/api/clinic";
import { Link } from "@/i18n/navigation";
import {
  dismissDuplicateAction,
  mergePatientsAction,
  undoPatientMergeAction,
} from "@/app/[locale]/(clinic)/actions";
import { Alert } from "@/components/ui/alert";
import { Modal } from "@/components/ui/overlay";

const keyOf = (p: PracticePerson) => `${p.patientId}:${p.familyMemberId ?? ""}`;

export const recordPath = (clinicSlug: string, p: { patientId: string; familyMemberId: string | null }) =>
  `/clinic/${clinicSlug}/patients/${p.patientId}${p.familyMemberId ? `/family/${p.familyMemberId}` : ""}`;

const label = (p: PracticePerson) => `${p.fullName ?? "—"} (${p.mrn ?? "—"})`;

/**
 * "Review & merge" and "Dismiss" for one possible duplicate pair. Merging
 * asks which record to keep, side by side; the other is linked into it
 * inside the clinic (nothing moves between the patients' accounts).
 */
export async function DuplicatePairActions({
  locale,
  clinicSlug,
  clinicId,
  a,
  b,
}: {
  locale: string;
  clinicSlug: string;
  clinicId: string;
  a: PracticePerson;
  b: PracticePerson;
}) {
  const t = await getTranslations("clinic.duplicates");
  const merge = mergePatientsAction.bind(null, locale, clinicSlug, clinicId);
  const dismiss = dismissDuplicateAction.bind(null, locale, clinicSlug, clinicId);
  const rows: Array<[string, (p: PracticePerson) => string]> = [
    [t("fields.name"), (p) => p.fullName ?? "—"],
    [t("fields.mrn"), (p) => p.mrn ?? "—"],
    [t("fields.nationalId"), (p) => p.nationalId ?? "—"],
    [t("fields.dob"), (p) => p.dob ?? "—"],
    [t("fields.phone"), (p) => p.phone ?? "—"],
  ];

  return (
    <div className="flex flex-wrap gap-2">
      <Modal
        trigger={t("reviewMerge")}
        triggerVariant="secondary"
        title={t("reviewMerge")}
        description={t("mergePrompt")}
        formAction={merge}
        submitLabel={t("merge")}
        size="lg"
      >
        <input type="hidden" name="subject" value={keyOf(a)} />
        <input type="hidden" name="subject" value={keyOf(b)} />
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="w-32" />
                {[a, b].map((p, i) => (
                  <th key={keyOf(p)} className="px-2 pb-2 text-start">
                    <label className="flex items-center gap-2 font-semibold text-text">
                      <input type="radio" name="kept" value={keyOf(p)} required defaultChecked={i === 0} className="size-4 accent-primary-600" />
                      {t("keepThis")}
                    </label>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([name, value]) => (
                <tr key={name} className="border-t border-border">
                  <th scope="row" className="py-2 pe-2 text-start text-xs font-medium text-text-muted">
                    {name}
                  </th>
                  {[a, b].map((p) => (
                    <td key={keyOf(p)} className="px-2 py-2 text-text">
                      {value(p)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-text-muted">{t("mergeNote")}</p>
      </Modal>
      <Modal
        trigger={t("dismiss")}
        triggerVariant="secondary"
        title={t("dismissTitle")}
        description={t("dismissPrompt", { a: label(a), b: label(b) })}
        formAction={dismiss}
        submitLabel={t("dismissConfirm")}
      >
        <input type="hidden" name="subject" value={keyOf(a)} />
        <input type="hidden" name="subject" value={keyOf(b)} />
      </Modal>
    </div>
  );
}

/** Why two records were flagged, in a sentence. */
export async function reasonText(reasons: DuplicateReason[]) {
  const t = await getTranslations("clinic.duplicates");
  return reasons.includes("nationalId") && reasons.includes("phoneDob")
    ? t("reasons.both")
    : reasons.includes("nationalId")
      ? t("reasons.nationalId")
      : t("reasons.phoneDob");
}

/**
 * The top of a record: merged into another (with Undo), records merged
 * into this one, and possible duplicates to review. Only staff who can
 * merge get the buttons; everyone sees the warnings.
 */
export async function MergeNotices({
  locale,
  clinicSlug,
  clinicId,
  self,
  view,
  canMerge,
}: {
  locale: string;
  clinicSlug: string;
  clinicId: string;
  self: PracticePerson;
  view: MergeView;
  canMerge: boolean;
}) {
  const t = await getTranslations("clinic.duplicates");
  const undo = undoPatientMergeAction.bind(null, locale, clinicSlug, clinicId);
  const undoButton = (mergeId: string, other: PracticePerson) =>
    canMerge && (
      <Modal
        trigger={t("undo")}
        triggerVariant="link"
        title={t("undoTitle")}
        description={t("undoPrompt", { a: label(self), b: label(other) })}
        formAction={undo}
        submitLabel={t("undo")}
      >
        <input type="hidden" name="mergeId" value={mergeId} />
      </Modal>
    );

  return (
    <div className="mb-4 flex flex-col gap-3">
      {view.mergedInto && (
        <Alert
          tone="info"
          title={t("mergedInto", { name: label(view.mergedInto) })}
          description={
            <span className="flex flex-wrap items-center gap-3">
              <Link href={recordPath(clinicSlug, view.mergedInto)} className="font-semibold underline">
                {t("openKept")}
              </Link>
              {undoButton(view.mergedInto.mergeId, view.mergedInto)}
            </span>
          }
        />
      )}
      {view.mergedHere.length > 0 && (
        <Alert
          tone="info"
          title={t("mergedHereTitle")}
          description={
            <ul className="mt-1 flex flex-col gap-1">
              {view.mergedHere.map((m) => (
                <li key={m.mergeId} className="flex flex-wrap items-center gap-3">
                  <Link href={recordPath(clinicSlug, m)} className="underline">
                    {label(m)}
                  </Link>
                  {undoButton(m.mergeId, m)}
                </li>
              ))}
            </ul>
          }
        />
      )}
      {await Promise.all(
        view.possibleDuplicates.map(async (d) => (
          <Alert
            key={keyOf(d)}
            tone="warning"
            title={t("possibleDuplicate", { name: label(d), reason: await reasonText(d.reasons) })}
            description={
              <span className="mt-1 flex flex-wrap items-center gap-3">
                <Link href={recordPath(clinicSlug, d)} className="font-semibold underline">
                  {t("openOther")}
                </Link>
                {canMerge && (
                  <DuplicatePairActions locale={locale} clinicSlug={clinicSlug} clinicId={clinicId} a={self} b={d} />
                )}
              </span>
            }
          />
        )),
      )}
    </div>
  );
}
