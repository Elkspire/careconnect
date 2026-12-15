"use client";

import { Banknote, CheckCircle2, Mail, Printer, Search } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import {
  createContext,
  useContext,
  useId,
  useState,
  useTransition,
  type FormEvent,
  type ReactNode,
} from "react";
import { PATIENT_PAYER, TRIAGE_FLAG, type PatientPayer } from "@careconnect/shared-types";
import type { CheckInWizardResult, EmailTokenResult } from "@/app/[locale]/(clinic)/actions";
import type { TodayAppointment } from "@/lib/api/clinic";
import { Link } from "@/i18n/navigation";
import { formatFee } from "@/lib/format-fee";
import { formatClinicTime } from "@/lib/format-time";
import { ageInYears } from "@/lib/patient-display";
import { Modal } from "@/components/ui/overlay";
import { VitalsFields } from "@/components/vitals-fields";

type Step = 1 | 2 | 3 | 4;
type Success = Extract<CheckInWizardResult, { status: "success" }>;

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const chip =
  "tap-target inline-flex cursor-pointer items-center rounded-full border border-border-strong bg-surface px-3.5 py-1.5 text-sm font-medium text-text transition hover:border-primary-500 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary-600";
const chipOn = "peer-checked:border-primary-700 peer-checked:bg-primary-700 peer-checked:text-text-on-primary";
const chipDanger = "peer-checked:border-danger-fg peer-checked:bg-danger-fg peer-checked:text-surface";
const primaryButton =
  "tap-target inline-flex items-center justify-center gap-2 rounded-md bg-primary-700 px-5 py-2 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800 disabled:cursor-not-allowed disabled:opacity-50";
const secondaryButton =
  "tap-target inline-flex items-center justify-center gap-2 rounded-md border border-border-strong bg-surface px-4 py-2 text-sm font-semibold text-text transition hover:bg-surface-muted";

/** The slip's second language: Urdu whatever the screen is in, for the patient. */
const URDU_YOUR_TOKEN = "آپ کا ٹوکن";
const URDU_WATCH_SCREEN = "اپنے نمبر کے لیے اسکرین دیکھیں";

/**
 * The front desk's check-in, in the plan's four steps: find today's booking,
 * confirm the details (reason, quick triage, consent, and vitals if the
 * desk can take them), say who pays and when, then the token slip.
 *
 * One form across the steps (the others are just hidden), so the last
 * submit carries everything to checkInWizardAction.
 *
 * One wizard for the page, above the lists: checking a patient in moves
 * their card off Arriving when the page refreshes, and a wizard inside the
 * card would go with it, slip and all. CheckInButton opens it.
 */
const CheckInContext = createContext<(appointmentId?: string) => void>(() => {});

/** The page's check-in wizard opener, for a card dropped on the board. */
export function useCheckIn() {
  return useContext(CheckInContext);
}

/** Opens the page's check-in wizard: on this booking, or at the search. */
export function CheckInButton({
  appointmentId,
  className,
  children,
}: {
  appointmentId?: string;
  className: string;
  children: ReactNode;
}) {
  const open = useContext(CheckInContext);
  return (
    <button type="button" onClick={() => open(appointmentId)} className={className}>
      {children}
    </button>
  );
}

export function CheckInProvider({
  appointments,
  waitingByDoctor,
  clinicName,
  canRecordVitals,
  action,
  emailAction,
  children,
}: {
  /** Today's bookings that haven't arrived. */
  appointments: TodayAppointment[];
  /** Patients each doctor has waiting, for the doctor chip. */
  waitingByDoctor: Record<string, number>;
  clinicName: string;
  canRecordVitals: boolean;
  action: (formData: FormData) => Promise<CheckInWizardResult>;
  /** The slip's "Send by email". */
  emailAction: (appointmentId: string) => Promise<EmailTokenResult>;
  children: ReactNode;
}) {
  const t = useTranslations("clinic.checkInWizard");
  const tc = useTranslations("clinic");
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>(1);
  // A copy, not a lookup: once checked in, the booking leaves `appointments`.
  const [selected, setSelected] = useState<TodayAppointment>();
  const [fromCard, setFromCard] = useState(false);
  const [query, setQuery] = useState("");
  const [consent, setConsent] = useState(false);
  const [payer, setPayer] = useState<PatientPayer>("self_pay");
  const [error, setError] = useState<string>();
  const [slip, setSlip] = useState<Success>();
  const [pending, startTransition] = useTransition();
  const [email, setEmail] = useState<{ sentTo?: string; error?: string }>();
  const [sending, startSending] = useTransition();

  const locale = useLocale();

  const choose = (appt: TodayAppointment) => {
    setSelected(appt);
    setPayer(appt.usualPayer ?? "self_pay");
    setConsent(false);
    setError(undefined);
    setStep(2);
  };
  const begin = (appointmentId?: string) => {
    setSlip(undefined);
    setError(undefined);
    setQuery("");
    setEmail(undefined);
    const start = appointmentId && appointments.find((a) => a.appointmentId === appointmentId);
    setFromCard(!!start);
    if (start) choose(start);
    else {
      setSelected(undefined);
      setStep(1);
    }
    setOpen(true);
  };
  const close = () => setOpen(false);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (step === 2) {
      if (consent) setStep(3);
      return;
    }
    if (step !== 3 || pending) return;
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await action(formData);
      if (result.status === "error") {
        setError(result.message);
        return;
      }
      setError(undefined);
      setSlip(result);
      setStep(4);
    });
  };

  const needle = query.trim().toLowerCase();
  const digits = needle.replace(/\D/g, "");
  const matches = appointments.filter(
    (a) =>
      !needle ||
      a.patientFullName.toLowerCase().includes(needle) ||
      a.patientMrn.toLowerCase().includes(needle) ||
      (digits.length >= 3 && (a.patientPhone ?? "").replace(/\D/g, "").includes(digits)) ||
      (needle.includes("@") && (a.patientEmail ?? "").toLowerCase().includes(needle)),
  );

  const stepName = { 1: t("steps.find"), 2: t("steps.details"), 3: t("steps.payment"), 4: t("steps.token") }[step];
  const age = selected ? ageInYears(selected.patientDob) : null;

  const footer =
    step === 4 ? (
      <div className="flex justify-end">
        <button type="button" onClick={close} className={primaryButton}>
          {t("done")}
        </button>
      </div>
    ) : (
      <div className="flex items-center justify-between gap-3">
        {step > 1 && !(step === 2 && fromCard) ? (
          <button type="button" onClick={() => setStep((s) => (s - 1) as Step)} className={secondaryButton}>
            {t("back")}
          </button>
        ) : (
          <span />
        )}
        {step === 2 && (
          <button type="submit" form={formId} disabled={!consent} className={primaryButton}>
            {t("continue")}
          </button>
        )}
        {step === 3 && (
          <button type="submit" form={formId} disabled={pending} className={primaryButton}>
            {t("issueToken")}
          </button>
        )}
      </div>
    );

  return (
    <CheckInContext.Provider value={begin}>
      {children}
      <Modal
        open={open}
        onClose={close}
        title={t("title")}
        description={t("stepOf", { step, name: stepName })}
        footer={footer}
      >
        {/* Progress: one bar per step. */}
        <div className="mb-5 grid grid-cols-4 gap-2" aria-hidden>
          {[1, 2, 3, 4].map((n) => (
            <span key={n} className={`h-1 rounded-full ${n <= step ? "bg-primary-700" : "bg-border"}`} />
          ))}
        </div>

        {error && (
          <p role="alert" className="mb-4 rounded-md bg-danger-bg px-3 py-2 text-sm font-medium text-danger-fg">
            {error}
          </p>
        )}

        {/* Step 1: find the booking. */}
        <section hidden={step !== 1}>
          <label className="mb-1.5 block text-xs font-semibold text-text-label" htmlFor={`${formId}-q`}>
            {t("searchLabel")}
          </label>
          <div className="relative mb-4">
            <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-text-faint" />
            <input
              id={`${formId}-q`}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("searchPlaceholder")}
              className={`${inputClasses} ps-9`}
            />
          </div>
          <h3 className="mb-2 text-xs font-semibold text-text-label">{t("notArrived")}</h3>
          {matches.length === 0 ? (
            <p className="py-4 text-center text-sm text-text-muted">
              {appointments.length === 0 ? t("nobody") : t("noMatches")}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {matches.map((a) => (
                <li key={a.appointmentId}>
                  <button
                    type="button"
                    onClick={() => choose(a)}
                    className="tap-target flex w-full items-center gap-4 rounded-lg border border-border px-3 py-2.5 text-start transition hover:border-primary-500 hover:bg-primary-50"
                  >
                    <bdi dir="ltr" className="w-20 shrink-0 text-sm font-semibold text-text">
                      {formatClinicTime(a.scheduledStart, locale)}
                    </bdi>
                    <span className="min-w-0 flex-1">
                      <b className="block truncate text-sm font-semibold text-text">{a.patientFullName}</b>
                      <small className="block truncate text-xs text-text-muted">
                        {a.practitionerFullName}
                        {a.reason ? ` · ${a.reason}` : ""}
                      </small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {selected && step !== 4 && (
          <form id={formId} key={selected.appointmentId} onSubmit={submit}>
            <input type="hidden" name="appointmentId" value={selected.appointmentId} />

            {/* Step 2: confirm the details. */}
            <section hidden={step !== 2} className="flex flex-col gap-4">
              <div className="flex items-center gap-3 rounded-lg bg-surface-muted p-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary-100 text-sm font-semibold text-primary-800">
                  {initials(selected.patientFullName)}
                </span>
                <span className="min-w-0 flex-1">
                  <b className="block truncate font-semibold text-text">{selected.patientFullName}</b>
                  <small className="block text-xs text-text-muted">
                    <bdi dir="ltr">{selected.patientMrn}</bdi>
                    {age !== null && ` · ${tc("schedule.age", { age })}`}
                    {selected.patientGender &&
                      ` · ${tc(`schedule.gender.${selected.patientGender}` as "schedule.gender.male")}`}
                  </small>
                </span>
              </div>

              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-xs font-semibold text-text-label">{t("mobile")}</dt>
                  <dd className="text-text">
                    {selected.patientPhone ? <bdi dir="ltr">{selected.patientPhone}</bdi> : t("noMobile")}
                  </dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-xs font-semibold text-text-label">{t("emailLabel")}</dt>
                  <dd className="truncate text-text">
                    {selected.patientEmail ? <bdi dir="ltr">{selected.patientEmail}</bdi> : t("noEmailShort")}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold text-text-label">{t("doctor")}</dt>
                  <dd className="text-text">
                    {selected.practitionerFullName} ·{" "}
                    {t("waiting", { count: waitingByDoctor[selected.practitionerId] ?? 0 })}
                  </dd>
                </div>
              </dl>

              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-text-label">{t("reasonLabel")}</span>
                <input
                  type="text"
                  name="reason"
                  maxLength={300}
                  defaultValue={selected.reason ?? ""}
                  placeholder={t("reasonPlaceholder")}
                  className={inputClasses}
                />
              </label>

              <fieldset className="rounded-lg border border-danger-fg/30 bg-danger-bg/50 p-3">
                <legend className="px-1 text-xs font-semibold text-danger-fg">{t("triageTitle")}</legend>
                <div className="flex flex-wrap gap-2">
                  {TRIAGE_FLAG.map((flag) => (
                    <label key={flag} className="relative">
                      <input type="checkbox" name="triageFlags" value={flag} className="peer sr-only" />
                      <span className={`${chip} ${chipDanger}`}>{t(`triage.${flag}`)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              {canRecordVitals && (
                <details className="rounded-lg border border-border p-3">
                  <summary className="cursor-pointer text-sm font-semibold text-text">{t("vitalsTitle")}</summary>
                  <p className="mb-3 mt-1 text-xs text-text-muted">{t("vitalsHint")}</p>
                  <VitalsFields />
                </details>
              )}

              <label className="flex items-start gap-2.5 text-sm text-text">
                <input
                  type="checkbox"
                  name="consent"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                  className="mt-0.5 size-4 accent-primary-700"
                />
                {t("consent")}
              </label>
            </section>

            {/* Step 3: who pays, and when. */}
            <section hidden={step !== 3} className="flex flex-col gap-4">
              <fieldset>
                <legend className="mb-2 text-xs font-semibold text-text-label">{t("whoPays")}</legend>
                <div className="flex flex-wrap gap-2">
                  {PATIENT_PAYER.map((p) => (
                    <label key={p} className="relative">
                      <input
                        type="radio"
                        name="payer"
                        value={p}
                        checked={payer === p}
                        onChange={() => setPayer(p)}
                        className="peer sr-only"
                      />
                      <span className={`${chip} ${chipOn}`}>{tc(`patientCare.payers.${p}`)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="rounded-lg border border-border">
                <div className="flex justify-between gap-3 border-b border-border px-3 py-2.5 text-sm text-text">
                  <span>{t("consultation", { doctor: selected.practitionerFullName })}</span>
                  <b className="font-semibold">{selected.fee ? formatFee(selected.fee, locale) : "—"}</b>
                </div>
                <div className="flex justify-between gap-3 px-3 py-2.5 text-text">
                  <b className="text-sm font-semibold">{t("patientPays")}</b>
                  <b className="text-lg font-bold">
                    {payer === "self_pay"
                      ? selected.fee
                        ? formatFee(selected.fee, locale)
                        : "—"
                      : t("billedTo", { payer: tc(`patientCare.payers.${payer}`) })}
                  </b>
                </div>
              </div>

              <fieldset>
                <legend className="mb-2 text-xs font-semibold text-text-label">{t("whenCollect")}</legend>
                <div className="flex flex-wrap gap-2">
                  {(["after_consult", "advance"] as const).map((c) => (
                    <label key={c} className="relative">
                      <input
                        type="radio"
                        name="collectPayment"
                        value={c}
                        defaultChecked={c === "after_consult"}
                        className="peer sr-only"
                      />
                      <span className={`${chip} ${chipOn}`}>{t(`collect.${c}`)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </section>
          </form>
        )}

        {/* Step 4: the token slip. */}
        {step === 4 && slip && selected && (
          <div className="flex flex-col items-center gap-4">
            <span className="grid size-14 place-items-center rounded-full bg-success-bg text-success-fg">
              <CheckCircle2 aria-hidden className="size-7" />
            </span>
            <h3 className="text-lg font-bold text-text">{t("checkedIn")}</h3>
            {slip.vitalsSaved === false && (
              <p role="alert" className="rounded-md bg-warning-bg px-3 py-2 text-sm text-warning-fg">
                {t("vitalsNotSaved")}
              </p>
            )}
            {slip.advance && (
              <Link href={slip.advance.href} onClick={close} className={`${primaryButton} no-underline`}>
                <Banknote aria-hidden className="size-4" />
                {t("takeAdvance", { amount: formatFee(slip.advance.due, locale) })}
              </Link>
            )}
            <div
              dir="ltr"
              className="print-slip w-full max-w-72 rounded-md border border-dashed border-border-strong p-4 text-center font-mono text-xs text-text"
            >
              <b className="block text-sm uppercase tracking-wide">{clinicName}</b>
              <div className="my-3 border-t border-dashed border-border-strong" />
              <p>
                {t("yourToken").toUpperCase()}
                {locale !== "ur" && (
                  <>
                    {" · "}
                    <span lang="ur">{URDU_YOUR_TOKEN}</span>
                  </>
                )}
              </p>
              <p className="my-1 text-5xl font-bold tracking-tight">{slip.token ?? "—"}</p>
              <p className="font-semibold">{selected.practitionerFullName}</p>
              <p className="mt-2">
                {selected.patientFullName} · {selected.patientMrn}
              </p>
              <p>{t("checkedInAt", { time: formatClinicTime(slip.checkedInAt, locale) })}</p>
              <p>{t("ahead", { count: slip.patientsAhead, minutes: slip.estimatedWaitMinutes })}</p>
              <div className="my-3 border-t border-dashed border-border-strong" />
              <p>{t("watchScreen")}</p>
              {locale !== "ur" && (
                <p lang="ur" dir="rtl" className="font-sans text-sm">
                  {URDU_WATCH_SCREEN}
                </p>
              )}
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              <button type="button" onClick={() => window.print()} className={secondaryButton}>
                <Printer aria-hidden className="size-4" />
                {t("print")}
              </button>
              <button
                type="button"
                disabled={!selected.patientHasEmail || sending || !!email?.sentTo}
                onClick={() =>
                  startSending(async () => {
                    const r = await emailAction(selected.appointmentId);
                    setEmail(r.status === "success" ? { sentTo: r.sentTo } : { error: r.message });
                  })
                }
                className={secondaryButton}
              >
                <Mail aria-hidden className="size-4" />
                {email?.sentTo ? t("email.sent") : t("email.send")}
              </button>
            </div>
            {!selected.patientHasEmail && <p className="text-xs text-text-muted">{t("email.noEmail")}</p>}
            {email?.sentTo && (
              <p role="status" className="text-xs text-success-fg">
                {t("email.sentTo", { email: email.sentTo })}
              </p>
            )}
            {email?.error && (
              <p role="alert" className="text-xs text-danger-fg">
                {email.error}
              </p>
            )}
          </div>
        )}
      </Modal>
    </CheckInContext.Provider>
  );
}

function initials(name: string): string {
  return name
    .replace(/^\s*dr\.?\s+/i, "")
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

