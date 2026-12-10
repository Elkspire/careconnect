"use client";

import { ChevronLeft, ChevronRight, UserPlus } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import type { VisitType } from "@careconnect/shared-types";
import type { PhoneBookingResult } from "@/app/[locale]/(clinic)/schedule-actions";
import {
  chipClasses,
  DaySlotPicker,
  inputClasses,
  PatientPicker,
  type LoadSlots,
  type PatientMatch,
} from "@/components/schedule/schedule-modals";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";
import { addDays } from "@/lib/add-days";
import type { FormResult } from "@/lib/form-result";
import { formatClinicDateTime } from "@/lib/format-time";

export interface DeskDoctor {
  id: string;
  name: string;
  visitTypes: VisitType[];
}

const WEEK = 7;
/** A home visit needs an address, so patients book those themselves. */
const bookable = (doctor?: DeskDoctor): VisitType[] => (doctor?.visitTypes ?? []).filter((v) => v !== "home");
/** Enough digits to be a number rather than a name. */
const looksLikePhone = (query: string) => query.replace(/\D/g, "").length >= 4;

/**
 * The plan's Phone booking: find the caller (or take a new one's details),
 * then doctor, visit type, day and slot. Also how a no-show is booked again,
 * with the patient, doctor and visit type already picked. Give it a new `key` each time
 * it opens.
 */
export function PhoneBookingModal({
  open,
  onClose,
  onBooked,
  doctors,
  startPatient,
  startDoctorId,
  startVisitType,
  today,
  action,
  search,
  loadSlots,
}: {
  open: boolean;
  onClose: () => void;
  onBooked: (result: FormResult) => void;
  doctors: DeskDoctor[];
  startPatient?: PatientMatch;
  startDoctorId?: string;
  startVisitType?: VisitType;
  today: string;
  action: (formData: FormData) => Promise<PhoneBookingResult>;
  search: (query: string) => Promise<PatientMatch[]>;
  loadSlots: LoadSlots;
}) {
  const t = useTranslations("clinic.deskAppointments.phone");
  const tSchedule = useTranslations("clinic.schedule");
  const tTypes = useTranslations("visitTypes");
  const locale = useLocale();
  const [patient, setPatient] = useState<PatientMatch | null>(startPatient ?? null);
  // What was typed when "New caller" was pressed, or null when searching.
  const [newCaller, setNewCaller] = useState<string | null>(null);
  const [doctor, setDoctor] = useState(doctors.find((d) => d.id === startDoctorId) ?? doctors[0]);
  const types = bookable(doctor);
  const [chosenType, setChosenType] = useState<VisitType>(startVisitType ?? "in_clinic");
  const visitType = types.includes(chosenType) ? chosenType : types[0];
  const [from, setFrom] = useState(today);
  const [version, setVersion] = useState(0);

  const submit = async (formData: FormData): Promise<FormResult | void> => {
    const result = await action(formData);
    if (result.status === "error") {
      if (result.patient) {
        setPatient(result.patient);
        setNewCaller(null);
      }
      setVersion((v) => v + 1); // the slot may be gone: show what's open now
      return result;
    }
    // Everything the desk reads back to the caller.
    onBooked({
      ...result,
      message: t("booked", {
        name: patient?.fullName ?? String(formData.get("fullName")),
        when: formatClinicDateTime(String(formData.get("scheduledStart")), locale),
        doctor: doctor?.name ?? "",
      }),
    });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={startPatient ? t("againTitle", { name: startPatient.fullName }) : t("title")}
      description={startPatient ? undefined : t("description")}
      formAction={submit}
      submitLabel={tSchedule("bookAppointment")}
    >
      <div className="flex flex-col gap-4">
        {newCaller === null ? (
          <div role="group" aria-label={t("caller")}>
            <p className="mb-1.5 text-sm font-semibold text-text-label">{t("caller")}</p>
            <PatientPicker
              patient={patient}
              onPick={setPatient}
              search={search}
              onNew={(query, matches) =>
                query.length >= 2 &&
                matches && (
                  <div className="mt-2 flex flex-wrap items-center gap-x-3">
                    {matches.length === 0 && <p className="text-sm text-text-muted">{t("noMatch")}</p>}
                    <button
                      type="button"
                      onClick={() => setNewCaller(query)}
                      className="tap-target inline-flex items-center gap-1.5 text-sm font-semibold text-primary-700 hover:text-primary-800"
                    >
                      <UserPlus aria-hidden className="size-4" />
                      {t("newCaller")}
                    </button>
                  </div>
                )
              }
            />
          </div>
        ) : (
          <fieldset className="rounded-lg border border-border p-4">
            <legend className="px-1 text-sm font-semibold text-text-label">{t("newCaller")}</legend>
            <input type="hidden" name="newCaller" value="1" />
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label={t("name")}>
                <input
                  name="fullName"
                  required
                  maxLength={120}
                  autoComplete="off"
                  defaultValue={looksLikePhone(newCaller) ? "" : newCaller}
                  className={inputClasses}
                />
              </FormField>
              <FormField label={t("mobile")}>
                <input
                  name="phone"
                  type="tel"
                  inputMode="tel"
                  required
                  autoComplete="off"
                  placeholder="0300 1234567"
                  defaultValue={looksLikePhone(newCaller) ? newCaller : ""}
                  className={inputClasses}
                />
              </FormField>
              <div className="sm:col-span-2">
                <FormField label={t("email")} hint={t("emailHint")}>
                  <input
                    name="email"
                    type="email"
                    required
                    autoComplete="off"
                    placeholder="name@example.com"
                    className={inputClasses}
                  />
                </FormField>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setNewCaller(null)}
              className="tap-target mt-2 text-xs font-semibold text-primary-700 hover:text-primary-800"
            >
              {t("searchInstead")}
            </button>
          </fieldset>
        )}

        <fieldset>
          <legend className="mb-2 text-sm font-semibold text-text-label">{tSchedule("doctorLabel")}</legend>
          <div className="flex flex-wrap gap-2">
            {doctors.map((d) => (
              <label key={d.id} className="relative">
                <input
                  type="radio"
                  name="practitionerId"
                  value={d.id}
                  checked={d.id === doctor?.id}
                  onChange={() => setDoctor(d)}
                  className="peer sr-only"
                />
                <span className={chipClasses}>{d.name}</span>
              </label>
            ))}
          </div>
        </fieldset>

        {types.length === 1 && <input type="hidden" name="visitType" value={types[0]} />}
        {types.length > 1 && (
          <fieldset>
            <legend className="mb-2 text-sm font-semibold text-text-label">{t("type")}</legend>
            <div className="flex flex-wrap gap-2">
              {types.map((type) => (
                <label key={type} className="relative">
                  <input
                    type="radio"
                    name="visitType"
                    value={type}
                    checked={type === visitType}
                    onChange={() => setChosenType(type)}
                    className="peer sr-only"
                  />
                  <span className={chipClasses}>{tTypes(type)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {doctor && visitType ? (
          <div>
            <DaySlotPicker
              // A new doctor, type or week starts again at its first open day.
              key={`${doctor.id}|${visitType}|${from}`}
              practitionerId={doctor.id}
              visitType={visitType}
              fromDate={from}
              dayCount={WEEK}
              version={version}
              locale={locale}
              loadSlots={loadSlots}
            />
            <div className="mt-3 flex gap-4 text-xs font-semibold text-primary-700">
              {from > today && (
                <button
                  type="button"
                  onClick={() => setFrom(addDays(from, -WEEK))}
                  className="tap-target inline-flex items-center gap-1 hover:text-primary-800"
                >
                  <ChevronLeft aria-hidden className="size-4 rtl:rotate-180" />
                  {t("earlier")}
                </button>
              )}
              <button
                type="button"
                onClick={() => setFrom(addDays(from, WEEK))}
                className="tap-target inline-flex items-center gap-1 hover:text-primary-800"
              >
                {t("later")}
                <ChevronRight aria-hidden className="size-4 rtl:rotate-180" />
              </button>
            </div>
          </div>
        ) : (
          <p className="text-sm text-text-muted">{t("homeOnly")}</p>
        )}

        <FormField label={t("reason")}>
          <input
            type="text"
            name="reason"
            maxLength={300}
            placeholder={tSchedule("reasonPlaceholder")}
            className={inputClasses}
          />
        </FormField>
      </div>
    </Modal>
  );
}
