import { X } from "lucide-react";
import { getTranslations } from "next-intl/server";
import {
  getClinicFamilyMemberDetail,
  getClinicPatientDetail,
  getLatestVitals,
} from "@/lib/api/clinic";
import { unlessRefused } from "@/lib/api/audit";
import { Link } from "@/i18n/navigation";
import { formatClinicDate, formatClinicDateTime } from "@/lib/format-time";
import { ageInYears, isUpcoming, nationalIdKind } from "@/lib/patient-display";
import { InitialsAvatar } from "@/components/ui/avatar";
import { Card } from "@/components/ui/card";
import { AcuityBadge, PatientStatusBadge } from "@/components/patient-badges";
import { recordPath } from "@/components/duplicate-actions";

/**
 * The plan's "Patient details" panel beside the list: who they are, how to
 * reach them, their next appointment, latest vitals (for staff who may see
 * records) and family, without leaving the list.
 */
export async function PatientSidePanel({
  locale,
  clinicSlug,
  clinicId,
  patientId,
  familyMemberId,
  closeHref,
  canViewClinical,
}: {
  locale: string;
  clinicSlug: string;
  clinicId: string;
  patientId: string;
  familyMemberId: string | null;
  closeHref: string;
  canViewClinical: boolean;
}) {
  const t = await getTranslations("clinic");
  const detail = familyMemberId
    ? await getClinicFamilyMemberDetail(clinicId, patientId, familyMemberId).catch(() => null)
    : await getClinicPatientDetail(clinicId, patientId).catch(() => null);
  if (!detail) return null;

  const person =
    "familyMember" in detail
      ? {
          fullName: detail.familyMember.fullName,
          mrn: detail.familyMember.mrn,
          nationalId: detail.familyMember.nationalId,
          dob: detail.familyMember.dob,
          gender: detail.familyMember.gender,
          phone: detail.familyMember.guardianPhone,
          email: detail.familyMember.guardianEmail,
          payer: detail.familyMember.payer,
          city: detail.familyMember.guardianCity,
        }
      : {
          fullName: detail.patient.fullName,
          mrn: detail.patient.mrn,
          nationalId: detail.patient.nationalId,
          dob: detail.patient.dob,
          gender: detail.patient.gender,
          phone: detail.patient.phone,
          email: detail.patient.email,
          payer: detail.patient.payer,
          city: detail.patient.city,
        };
  const vitals = canViewClinical
    ? await unlessRefused(
        getLatestVitals(clinicId, patientId, familyMemberId).then((v) => ({ v })),
      ).then((r) => r?.v ?? null)
    : null;
  const next = detail.appointments
    .filter((a) => a.status === "booked" && isUpcoming(a.scheduledStart))
    .sort((a, b) => a.scheduledStart.localeCompare(b.scheduledStart))[0];
  const age = ageInYears(person.dob);
  const sub = [
    age !== null ? t("patientCare.ageShort", { age }) : null,
    person.gender ? t(`patientCare.genderShort.${person.gender}` as "patientCare.genderShort.male") : null,
    person.mrn,
  ].filter(Boolean);
  const family =
    "familyMember" in detail
      ? [
          {
            name: detail.familyMember.guardianFullName,
            note: t("panel.accountHolder"),
          },
        ]
      : detail.familyMembers.map((f) => ({ name: f.fullName, note: t("panel.familyMember") }));

  const item = (label: string, value: React.ReactNode) => (
    <div className="min-w-0">
      <dt className="text-xs text-text-muted">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-semibold text-text">{value}</dd>
    </div>
  );
  const vital = (label: string, value: string | null) =>
    value && (
      <div className="rounded-md bg-surface-muted p-3">
        <p className="text-xs text-text-muted">{label}</p>
        <p className="mt-0.5 text-base font-bold text-text">{value}</p>
      </div>
    );

  return (
    <Card padding="lg" className="lg:sticky lg:top-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-bold text-text">{t("panel.heading")}</h2>
        <Link href={closeHref} aria-label={t("panel.close")} className="tap-target inline-flex items-center justify-center rounded-md p-1.5 text-text-muted hover:bg-surface-muted">
          <X aria-hidden className="size-4" />
        </Link>
      </div>

      <div className="mt-4 flex items-center gap-3">
        <InitialsAvatar name={person.fullName} />
        <div className="min-w-0">
          <p className="truncate font-bold text-text">{person.fullName}</p>
          <p className="text-xs text-text-muted">{sub.join(" · ")}</p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            <AcuityBadge acuity={detail.care.acuity} />
            <PatientStatusBadge status={detail.care.status} />
          </div>
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-3">
        {item(t("phoneLabel"), person.phone ?? "—")}
        {item(t("emailLabel"), person.email ?? "—")}
        {item(t(`patientCare.nationalIdKind.${nationalIdKind(person.dob)}`), person.nationalId ?? "—")}
        {item(
          t("panel.nextAppointment"),
          next ? formatClinicDateTime(next.scheduledStart, locale) : t("panel.noneBooked"),
        )}
        {item(t("patientCare.payerLabel"), person.payer ? t(`patientCare.payers.${person.payer}`) : "—")}
        {item(t("patientCare.primaryDoctorLabel"), detail.care.primaryDoctorName ?? "—")}
        {item(t("patientCare.cityLabel"), person.city ?? "—")}
      </dl>

      {canViewClinical && (
        <div className="mt-4">
          {vitals ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                {vital(
                  t("bloodPressureLabel"),
                  vitals.systolicMmhg !== null || vitals.diastolicMmhg !== null
                    ? `${vitals.systolicMmhg ?? "—"}/${vitals.diastolicMmhg ?? "—"}`
                    : null,
                )}
                {vital(t("pulseLabel"), vitals.pulseBpm !== null ? String(vitals.pulseBpm) : null)}
                {vital(t("weightLabel"), vitals.weightKg !== null ? String(vitals.weightKg) : null)}
                {vital(t("temperatureLabel"), vitals.temperatureF !== null ? String(vitals.temperatureF) : null)}
                {vital(t("glucoseLabel"), vitals.glucoseMgDl !== null ? String(vitals.glucoseMgDl) : null)}
                {vital(t("spo2Label"), vitals.spo2Percent !== null ? String(vitals.spo2Percent) : null)}
              </div>
              <p className="mt-1.5 text-xs text-text-muted">
                {t("panel.vitalsRecorded", { date: formatClinicDate(vitals.recordedAt, locale) })}
              </p>
            </>
          ) : (
            <p className="text-sm text-text-muted">{t("noVitalsRecorded")}</p>
          )}
        </div>
      )}

      {family.length > 0 && (
        <div className="mt-4 rounded-md bg-surface-muted p-3">
          <p className="text-xs text-text-muted">{t("panel.family")}</p>
          <ul className="mt-1 text-sm font-semibold text-text">
            {family.map((f) => (
              <li key={f.name}>
                {f.name} <span className="font-normal text-text-muted">({f.note})</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Link
        href={recordPath(clinicSlug, { patientId, familyMemberId })}
        className="tap-target mt-5 flex w-full items-center justify-center rounded-md bg-primary-700 px-4 py-2.5 text-sm font-semibold text-text-on-primary no-underline transition hover:bg-primary-800"
      >
        {t("panel.openRecord")}
      </Link>
    </Card>
  );
}
