"use client";

import { CalendarClock, LoaderCircle, Plus, Search, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState, type ReactNode } from "react";
import type { VisitType } from "@careconnect/shared-types";
import type { DayAvailability } from "@/lib/api/booking";
import type { FormResult } from "@/lib/form-result";
import { addDays } from "@/lib/add-days";
import { formatClinicTime } from "@/lib/format-time";
import { intlLocale } from "@/i18n/routing";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";

type Slot = { start: string; end: string };
export type LoadSlots = (
  practitionerId: string,
  fromDate: string,
  toDate: string,
  visitType?: VisitType,
) => Promise<DayAvailability[]>;
type FormActionFn = (formData: FormData) => Promise<FormResult>;

export interface PatientMatch {
  patientId: string;
  familyMemberId: string | null;
  fullName: string;
  guardianFullName: string | null;
  mrn: string;
  phone: string | null;
  email: string | null;
}

export const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
export const chipClasses =
  "tap-target inline-flex cursor-pointer items-center justify-center rounded-full border border-border-strong bg-surface px-3.5 py-1.5 text-sm font-medium text-text transition hover:border-primary-500 peer-checked:border-primary-700 peer-checked:bg-primary-700 peer-checked:text-text-on-primary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary-600";

/** Slots as radio chips; the chosen one is posted as scheduledStart. */
function SlotChips({ slots, locale, label }: { slots: Slot[]; locale: string; label: string }) {
  return (
    <fieldset>
      <legend className="sr-only">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {slots.map((slot, i) => (
          <label key={slot.start} className="relative">
            <input
              type="radio"
              name="scheduledStart"
              value={slot.start}
              required
              defaultChecked={i === 0 && slots.length === 1}
              className="peer sr-only"
            />
            <span className={chipClasses}>{formatClinicTime(slot.start, locale)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Loads a doctor's open slots for a date range, again whenever it (or `version`) changes. */
function useSlots(
  loadSlots: LoadSlots,
  practitionerId: string,
  fromDate: string,
  toDate: string,
  visitType?: VisitType,
  version = 0,
) {
  const [state, setState] = useState<{ key: string; days: DayAvailability[] | null }>({ key: "", days: null });
  const key = [practitionerId, fromDate, toDate, visitType, version].join("|");
  useEffect(() => {
    if (!practitionerId || !fromDate) return;
    let live = true;
    loadSlots(practitionerId, fromDate, toDate, visitType)
      .then((days) => live && setState({ key, days }))
      .catch(() => live && setState({ key, days: [] }));
    return () => {
      live = false;
    };
  }, [loadSlots, practitionerId, fromDate, toDate, visitType, key]);
  return state.key === key ? state.days : null;
}

function Loading({ label }: { label: string }) {
  return (
    <p className="flex items-center gap-2 text-sm text-text-muted" role="status">
      <LoaderCircle aria-hidden className="size-4 animate-spin" />
      {label}
    </p>
  );
}

/**
 * Finds one of the branch's patients by name, MRN, phone or email, and posts
 * them as patientId and familyMemberId.
 */
export function PatientPicker({
  patient,
  onPick,
  search,
  onNew,
}: {
  patient: PatientMatch | null;
  onPick: (patient: PatientMatch | null) => void;
  search: (query: string) => Promise<PatientMatch[]>;
  /** Shown under the results (null while searching), for someone not on the list yet. */
  onNew?: (query: string, matches: PatientMatch[] | null) => ReactNode;
}) {
  const t = useTranslations("clinic.schedule");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ query: string; matches: PatientMatch[] } | null>(null);
  const searchId = useId();

  const trimmed = query.trim();
  useEffect(() => {
    if (patient || trimmed.length < 2) return;
    let live = true;
    const timer = setTimeout(() => {
      search(trimmed)
        .then((matches) => live && setResults({ query: trimmed, matches }))
        .catch(() => live && setResults({ query: trimmed, matches: [] }));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [search, trimmed, patient]);
  const matches = results?.query === trimmed ? results.matches : null;

  if (patient) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-md border border-primary-500 bg-primary-50 px-3 py-2">
        <span className="min-w-0 text-sm">
          <b className="block truncate font-semibold text-text">{patient.fullName}</b>
          <span className="block truncate text-xs text-text-muted">
            {[patient.mrn, patient.phone, patient.email, patient.guardianFullName && t("guardianOf", { name: patient.guardianFullName })]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        <button
          type="button"
          onClick={() => onPick(null)}
          className="tap-target inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-primary-700 hover:text-primary-800"
        >
          <X aria-hidden className="size-3.5" />
          {t("changePatient")}
        </button>
        <input type="hidden" name="patientId" value={patient.patientId} />
        <input type="hidden" name="familyMemberId" value={patient.familyMemberId ?? ""} />
      </div>
    );
  }
  return (
    <div>
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-text-faint" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("patientSearchPlaceholder")}
          aria-controls={searchId}
          autoComplete="off"
          className={`${inputClasses} ps-9`}
        />
      </div>
      <div id={searchId} aria-live="polite">
        {trimmed.length >= 2 &&
          (matches === null ? (
            <div className="mt-2">
              <Loading label={t("searching")} />
            </div>
          ) : matches.length === 0 ? (
            !onNew && <p className="mt-2 text-sm text-text-muted">{t("noPatientMatches")}</p>
          ) : (
            <ul className="mt-2 divide-y divide-border overflow-hidden rounded-md border border-border">
              {matches.map((m) => (
                <li key={`${m.patientId}:${m.familyMemberId ?? ""}`}>
                  <button
                    type="button"
                    onClick={() => onPick(m)}
                    className="tap-target flex w-full flex-col items-start px-3 py-2 text-start transition hover:bg-surface-muted"
                  >
                    <b className="text-sm font-semibold text-text">{m.fullName}</b>
                    <span className="text-xs text-text-muted">
                      {[m.mrn, m.phone, m.email, m.guardianFullName && t("guardianOf", { name: m.guardianFullName })]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ))}
      </div>
      {onNew?.(trimmed, matches)}
    </div>
  );
}

/** The plan's "New appointment": find the patient, pick the doctor, day and slot. */
export function NewAppointmentModal({
  doctors,
  defaultDoctorId,
  defaultDate,
  today,
  locale,
  action,
  search,
  loadSlots,
}: {
  doctors: Array<{ id: string; name: string }>;
  defaultDoctorId: string;
  defaultDate: string;
  today: string;
  locale: string;
  action: FormActionFn;
  search: (query: string) => Promise<PatientMatch[]>;
  loadSlots: LoadSlots;
}) {
  const t = useTranslations("clinic.schedule");
  return (
    <Modal
      trigger={
        <>
          <Plus aria-hidden className="size-4" />
          {t("newAppointment")}
        </>
      }
      triggerVariant="primary"
      title={t("newAppointment")}
      formAction={action}
      submitLabel={t("bookAppointment")}
    >
      <NewAppointmentFields
        doctors={doctors}
        defaultDoctorId={defaultDoctorId}
        defaultDate={defaultDate < today ? today : defaultDate}
        today={today}
        locale={locale}
        search={search}
        loadSlots={loadSlots}
      />
    </Modal>
  );
}

function NewAppointmentFields({
  doctors,
  defaultDoctorId,
  defaultDate,
  today,
  locale,
  search,
  loadSlots,
}: {
  doctors: Array<{ id: string; name: string }>;
  defaultDoctorId: string;
  defaultDate: string;
  today: string;
  locale: string;
  search: (query: string) => Promise<PatientMatch[]>;
  loadSlots: LoadSlots;
}) {
  const t = useTranslations("clinic.schedule");
  const [patient, setPatient] = useState<PatientMatch | null>(null);
  const [doctorId, setDoctorId] = useState(defaultDoctorId);
  const [date, setDate] = useState(defaultDate);
  const days = useSlots(loadSlots, doctorId, date, date);
  const slots = days?.[0]?.slots ?? [];

  return (
    <div className="flex flex-col gap-4">
      <FormField label={t("patientLabel")}>
        <PatientPicker patient={patient} onPick={setPatient} search={search} />
      </FormField>

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={t("doctorLabel")}>
          <select
            name="practitionerId"
            value={doctorId}
            onChange={(e) => setDoctorId(e.target.value)}
            className={inputClasses}
          >
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label={t("dateLabel")}>
          <input
            type="date"
            value={date}
            min={today}
            onChange={(e) => e.target.value && setDate(e.target.value)}
            className={inputClasses}
          />
        </FormField>
      </div>

      <FormField label={t("reasonLabel")}>
        <input type="text" name="reason" maxLength={300} placeholder={t("reasonPlaceholder")} className={inputClasses} />
      </FormField>

      <div>
        <p className="mb-2 text-sm font-semibold text-text-label">
          {date === today
            ? t("openSlotsToday")
            : t("openSlotsOn", {
                date: new Date(`${date}T00:00:00+05:00`).toLocaleDateString(intlLocale(locale), {
                  timeZone: "Asia/Karachi",
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                }),
              })}
        </p>
        {days === null ? (
          <Loading label={t("loadingSlots")} />
        ) : slots.length === 0 ? (
          <p className="text-sm text-text-muted">{t("noOpenSlots")}</p>
        ) : (
          <SlotChips slots={slots} locale={locale} label={t("openSlotsToday")} />
        )}
      </div>
    </div>
  );
}

const DEFAULT_DAYS = 5;

/** The plan's Reschedule: the doctor's next few days and their open slots. */
export function RescheduleModal({
  appointmentId,
  patientName,
  practitionerId,
  doctorName,
  fromDate,
  locale,
  action,
  loadSlots,
  triggerVariant = "secondary",
}: {
  appointmentId: string;
  patientName: string;
  practitionerId: string;
  doctorName: string;
  /** The first day offered: today, or the day being looked at if later. */
  fromDate: string;
  locale: string;
  action: FormActionFn;
  loadSlots: LoadSlots;
  triggerVariant?: "secondary" | "link";
}) {
  const t = useTranslations("clinic.schedule");
  return (
    <Modal
      trigger={
        <>
          <CalendarClock aria-hidden className="size-4" />
          {t("reschedule")}
        </>
      }
      triggerVariant={triggerVariant}
      title={t("rescheduleTitle", { name: patientName })}
      description={t("rescheduleHint", { doctor: doctorName })}
      formAction={action}
      submitLabel={t("confirmNewTime")}
    >
      <input type="hidden" name="appointmentId" value={appointmentId} />
      <DaySlotPicker practitionerId={practitionerId} fromDate={fromDate} locale={locale} loadSlots={loadSlots} />
    </Modal>
  );
}

/** A doctor's days from `fromDate`, opening on the first with a free slot, and that day's slots. */
export function DaySlotPicker({
  practitionerId,
  fromDate,
  dayCount = DEFAULT_DAYS,
  visitType,
  version,
  locale,
  loadSlots,
}: {
  practitionerId: string;
  fromDate: string;
  dayCount?: number;
  /** Left out: in-clinic. */
  visitType?: VisitType;
  /** Change it to load the slots again (one was just taken). */
  version?: number;
  locale: string;
  loadSlots: LoadSlots;
}) {
  const t = useTranslations("clinic.schedule");
  const toDate = addDays(fromDate, dayCount - 1);
  const days = useSlots(loadSlots, practitionerId, fromDate, toDate, visitType, version);
  const [picked, setPicked] = useState<string | null>(null);
  const firstOpen = days?.find((d) => d.slots.length > 0)?.date ?? fromDate;
  const selected = picked ?? firstOpen;
  const day = days?.find((d) => d.date === selected);
  const dateFormat = (date: string, options: Intl.DateTimeFormatOptions) =>
    new Date(`${date}T12:00:00+05:00`).toLocaleDateString(intlLocale(locale), { timeZone: "Asia/Karachi", ...options });

  return (
    <div className="flex flex-col gap-4">
      <fieldset>
        <legend className="mb-2 text-sm font-semibold text-text-label">{t("dateLabel")}</legend>
        <div className="flex flex-wrap gap-2">
          {Array.from({ length: dayCount }, (_, i) => addDays(fromDate, i)).map((date) => {
            const open = days?.find((d) => d.date === date)?.slots.length ?? 0;
            const active = date === selected;
            return (
              <button
                key={date}
                type="button"
                aria-pressed={active}
                onClick={() => setPicked(date)}
                className={`tap-target flex w-16 flex-col items-center rounded-lg border py-2 transition ${
                  active
                    ? "border-primary-700 bg-primary-700 text-text-on-primary"
                    : "border-border-strong bg-surface text-text hover:border-primary-500"
                } ${days && open === 0 && !active ? "opacity-60" : ""}`}
              >
                <span className="text-lg font-bold leading-tight">{dateFormat(date, { day: "numeric" })}</span>
                <span className="text-xs">{dateFormat(date, { weekday: "short" })}</span>
              </button>
            );
          })}
        </div>
      </fieldset>
      <div>
        <p className="mb-2 text-sm font-semibold text-text-label">{t("availableSlots")}</p>
        {days === null ? (
          <Loading label={t("loadingSlots")} />
        ) : !day || day.slots.length === 0 ? (
          <p className="text-sm text-text-muted">{t("noOpenSlots")}</p>
        ) : (
          <SlotChips key={selected} slots={day.slots} locale={locale} label={t("availableSlots")} />
        )}
      </div>
    </div>
  );
}
