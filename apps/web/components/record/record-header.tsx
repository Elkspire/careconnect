import { Mail, MapPin, Phone, Star } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { PATIENT_ACUITY, PATIENT_PAYER, type PatientPayer } from "@careconnect/shared-types";
import { Link } from "@/i18n/navigation";
import { listPrimaryDoctors, type ClinicAppointmentSummary, type PatientCare } from "@/lib/api/clinic";
import type { MedicalSummary } from "@/lib/api/medical-summary";
import { formatClinicDateTime, formatClinicDay } from "@/lib/format-time";
import { ageInYears, isUpcoming, nationalIdKind } from "@/lib/patient-display";
import {
  savePatientCareAction,
  savePatientIdentityAction,
  togglePatientFavoriteAction,
} from "@/app/[locale]/(clinic)/actions";
import { InitialsAvatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Modal } from "@/components/ui/overlay";
import { FormField } from "@/components/ui/form-field";
import { AcuityBadge, PatientStatusBadge } from "@/components/patient-badges";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/** Who the record is about. A family member's phone, email and city are the account holder's. */
export interface RecordPerson {
  fullName: string;
  mrn: string;
  /** Like phone and email, as the API sent it: masked for some staff. */
  nationalId: string | null;
  dob: string | null;
  gender: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  payer: PatientPayer | null;
  preferredLanguage: string;
}

/**
 * The top of a record: who they are, how to reach them, allergies and
 * conditions, and who looks after them. Clinical staff (editRecords) change
 * acuity, doctor and discharge; the front desk can record the CNIC /
 * B-Form too.
 */
export async function RecordHeader({
  locale,
  clinicSlug,
  clinicId,
  patientId,
  familyMemberId,
  person,
  guardian,
  familyCount,
  care,
  favorite,
  visits,
  summary,
  canEditCare,
  canEditIdentity,
}: {
  locale: string;
  clinicSlug: string;
  clinicId: string;
  patientId: string;
  familyMemberId?: string;
  person: RecordPerson;
  /** A family member's account holder. */
  guardian: { name: string; relationship: string; href: string } | null;
  familyCount: number;
  care: PatientCare;
  favorite: boolean;
  /** Newest first. */
  visits: ClinicAppointmentSummary[];
  /** Undefined for staff who may not see it. */
  summary: MedicalSummary | null | undefined;
  canEditCare: boolean;
  canEditIdentity: boolean;
}) {
  const [tAll, t, tRecord, doctors] = await Promise.all([
    getTranslations(),
    getTranslations("clinic.patientCare"),
    getTranslations("clinic.record"),
    canEditCare ? listPrimaryDoctors(clinicId) : [],
  ]);
  const { nationalId, payer } = person;
  // The household's city is edited on the account holder's record.
  const city = familyMemberId ? undefined : person.city;
  const kind = nationalIdKind(person.dob);
  const age = ageInYears(person.dob);
  const saveCare = savePatientCareAction.bind(null, locale, clinicSlug, clinicId, patientId, familyMemberId);
  const saveIdentity = savePatientIdentityAction.bind(null, locale, clinicSlug, clinicId, patientId, familyMemberId);

  const next = visits.filter((v) => v.status === "booked" && isUpcoming(v.scheduledStart)).at(-1);
  const last = visits.find((v) => v.status === "completed" || v.status === "checked_in");
  const facts = [
    age !== null && t("ageShort", { age }),
    person.gender && tRecord(`gender.${person.gender}` as "gender.male"),
    `${t("mrnLabel")} ${person.mrn}`,
    summary?.bloodGroup && // Isolated left to right, or Urdu shows B+ as +B.
      `${tAll("vault.bloodGroupLabel")} \u2066${summary.bloodGroup}\u2069`,
  ].filter(Boolean);

  const item = (label: string, value: React.ReactNode, note?: React.ReactNode) => (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-text-muted rtl:leading-loose">{label}</dt>
      <dd className="mt-0.5 text-sm font-semibold break-words text-text rtl:leading-loose">
        {value}
        {note && <span className="block text-xs font-normal text-text-muted">{note}</span>}
      </dd>
    </div>
  );
  const contact = "inline-flex min-w-0 items-center gap-1.5 break-all";

  return (
    <Card padding="lg">
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[2_1_22rem] items-start gap-4">
          <span className="hidden sm:block">
            <InitialsAvatar name={person.fullName} size="lg" />
          </span>
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[22px] font-bold break-words text-text">{person.fullName}</h1>
              <form action={togglePatientFavoriteAction.bind(null, locale, clinicSlug, clinicId)}>
                <input type="hidden" name="subject" value={`${patientId}:${familyMemberId ?? ""}`} />
                <input type="hidden" name="favorite" value={favorite ? "0" : "1"} />
                <button
                  type="submit"
                  aria-label={tAll(favorite ? "clinic.patientList.unstar" : "clinic.patientList.star", {
                    name: person.fullName,
                  })}
                  aria-pressed={favorite}
                  className="tap-target inline-flex items-center justify-center rounded-md p-1 text-text-faint hover:text-warning-fg"
                >
                  <Star aria-hidden className={`size-5 ${favorite ? "fill-warning-fg text-warning-fg" : ""}`} />
                </button>
              </form>
              <AcuityBadge acuity={care.acuity} />
              <PatientStatusBadge status={care.status} />
              {care.status === "discharged" && care.dischargedAt && (
                <span className="text-xs text-text-muted">
                  {t("dischargedOn", { date: formatClinicDay(care.dischargedAt, locale) })}
                </span>
              )}
            </div>
            <p className="text-sm text-text-muted">{facts.join(" · ")}</p>
            <p className="text-sm text-text-muted">
              {t(`nationalIdKind.${kind}`)}{" "}
              {nationalId ? (
                <bdi>{nationalId}</bdi>
              ) : (
                <span className="font-medium text-warning-fg">{t("notRecorded")}</span>
              )}
            </p>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-text-muted">
              {person.phone && (
                <span className={contact}>
                  <Phone aria-hidden className="size-4 shrink-0" />
                  {/* A masked number can't be called. */}
                  {person.phone.includes("•") ? (
                    <bdi>{person.phone}</bdi>
                  ) : (
                    <a href={`tel:${person.phone}`} className="font-medium text-primary-700 hover:text-primary-800">
                      <bdi>{person.phone}</bdi>
                    </a>
                  )}
                </span>
              )}
              {person.email && (
                <span className={contact}>
                  <Mail aria-hidden className="size-4 shrink-0" />
                  <bdi>{person.email}</bdi>
                </span>
              )}
              {person.city && (
                <span className={contact}>
                  <MapPin aria-hidden className="size-4 shrink-0" />
                  {person.city}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {summary !== undefined &&
                (summary?.allergies.length ? (
                  summary.allergies.map((a) => (
                    <Badge key={a} tone="red">
                      {tRecord("allergy", { name: a })}
                    </Badge>
                  ))
                ) : (
                  // Not "no allergies": nobody may have asked.
                  <Badge tone="gray">{tRecord("noAllergiesOnFile")}</Badge>
                ))}
              {summary?.chronicConditions.map((c) => (
                <Badge key={c} tone="purple">
                  {c}
                </Badge>
              ))}
              {(person.preferredLanguage === "ur" || person.preferredLanguage === "ur-Latn") && (
                <Badge tone="gray">{tRecord(`prefers.${person.preferredLanguage}`)}</Badge>
              )}
            </div>
          </div>
        </div>

        <dl className="grid min-w-0 flex-[1_1_20rem] grid-cols-2 gap-4 sm:grid-cols-3">
          {item(t("payerLabel"), payer ? t(`payers.${payer}`) : t("notSet"))}
          {item(t("primaryDoctorLabel"), care.primaryDoctorName ?? t("notSet"))}
          {item(
            tAll("clinic.dobLabel"),
            person.dob ? formatClinicDay(`${person.dob}T00:00:00+05:00`, locale) : t("notRecorded"),
          )}
          {item(
            tAll("clinic.lastVisitLabel"),
            last ? formatClinicDay(last.scheduledStart, locale) : tRecord("noVisits"),
            last?.practitionerName,
          )}
          {item(
            tRecord("nextVisit"),
            next ? formatClinicDateTime(next.scheduledStart, locale) : tAll("clinic.panel.noneBooked"),
            next && `${tAll(`visitTypes.${next.visitType}`)} · ${next.practitionerName}`,
          )}
          {guardian
            ? item(
                tAll("clinic.guardianLabel"),
                <Link href={guardian.href} className="text-primary-700 hover:text-primary-800">
                  {guardian.name}
                </Link>,
                tRecord("relationshipNote", { relationship: guardian.relationship }),
              )
            : item(tRecord("familyHeading"), tRecord("familyCount", { count: familyCount }))}
        </dl>
      </div>

      {(canEditCare || canEditIdentity) && (
        <div className="mt-5 flex flex-wrap gap-2 border-t border-border pt-4">
          {canEditCare && (
            <Modal
              trigger={t("editCare")}
              title={t("editCare")}
              description={person.fullName}
              formAction={saveCare}
              submitLabel={t("save")}
            >
              <div className="flex flex-col gap-4">
                <FormField label={t("acuityLabel")}>
                  <select name="acuity" defaultValue={care.acuity ?? ""} className={inputClasses}>
                    <option value="">{t("notSet")}</option>
                    {PATIENT_ACUITY.map((a) => (
                      <option key={a} value={a}>
                        {t(`acuity.${a}`)}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField label={t("primaryDoctorLabel")}>
                  <select name="primaryDoctorId" defaultValue={care.primaryDoctorId ?? ""} className={inputClasses}>
                    <option value="">{t("notSet")}</option>
                    {doctors.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.fullName}
                      </option>
                    ))}
                  </select>
                </FormField>
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    name="discharged"
                    defaultChecked={care.status === "discharged"}
                    className="mt-0.5 size-4 accent-primary-600"
                  />
                  <span className="text-sm text-text">
                    {t("dischargedLabel")}
                    <span className="block text-xs text-text-muted">{t("dischargedHint")}</span>
                  </span>
                </label>
              </div>
            </Modal>
          )}
          {canEditIdentity && (
            <Modal
              trigger={t("editDetails")}
              title={t("editDetails")}
              description={person.fullName}
              formAction={saveIdentity}
              submitLabel={t("save")}
            >
              <div className="flex flex-col gap-4">
                <FormField
                  label={t(`nationalIdKind.${kind}`)}
                  hint={nationalId ? t("nationalIdKeepHint", { current: nationalId }) : t("nationalIdHint")}
                >
                  <input
                    name="nationalId"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="00000-0000000-0"
                    className={inputClasses}
                  />
                </FormField>
                <FormField label={t("payerLabel")}>
                  <select name="payer" defaultValue={payer ?? ""} className={inputClasses}>
                    <option value="">{t("notSet")}</option>
                    {PATIENT_PAYER.map((p) => (
                      <option key={p} value={p}>
                        {t(`payers.${p}`)}
                      </option>
                    ))}
                  </select>
                </FormField>
                {city !== undefined && (
                  <FormField label={t("cityLabel")}>
                    <input name="city" maxLength={80} defaultValue={city ?? ""} className={inputClasses} />
                  </FormField>
                )}
              </div>
            </Modal>
          )}
        </div>
      )}
    </Card>
  );
}
