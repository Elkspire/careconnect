"use client";

import { MessageSquareText, Stethoscope } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { DOCTOR_STATUS, type DoctorStatus } from "@careconnect/shared-types";
import type { DoctorStatusRow } from "@/lib/api/clinic";
import type { FormResult } from "@/lib/form-result";
import { formatClinicTime } from "@/lib/format-time";
import { Card } from "@/components/ui/card";
import { Modal } from "@/components/ui/overlay";

type Action = (formData: FormData) => Promise<FormResult>;

const LATE_MINUTES = [5, 10, 15, 20, 30, 45, 60, 90, 120];
const BREAK_MINUTES = [10, 15, 20, 30];

/** Each status's pill: a dot and its colours. */
const TONE: Record<DoctorStatus, { pill: string; dot: string }> = {
  available: { pill: "bg-success-bg text-success-fg", dot: "bg-success-fg" },
  in_consult: { pill: "bg-primary-50 text-primary-800", dot: "bg-primary-600" },
  prayer_break: { pill: "bg-warning-bg text-warning-fg", dot: "bg-warning-fg" },
  running_late: { pill: "bg-danger-bg text-danger-fg", dot: "bg-danger-fg" },
};

const selectClasses =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const chip =
  "tap-target inline-flex cursor-pointer items-center gap-2 rounded-full border border-border-strong bg-surface px-3.5 py-1.5 text-sm font-medium text-text transition hover:border-primary-500 peer-checked:border-primary-700 peer-checked:bg-primary-700 peer-checked:text-text-on-primary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary-600";

/**
 * Where each doctor at the branch is right now, above the queue board:
 * available, in a consult, on a prayer break, or running late. The desk
 * (or the doctor) changes it here; running late can text the doctor's
 * patients still to be seen today. Calling a patient in sets "In consult"
 * by itself, and every desk sees a change through LiveQueue.
 */
export function DoctorStatusStrip({
  doctors,
  canMessage,
  setStatusAction,
  notifyAction,
}: {
  doctors: DoctorStatusRow[];
  /** messagePatients: may text the doctor's patients. */
  canMessage: boolean;
  setStatusAction: Action;
  notifyAction: Action;
}) {
  const t = useTranslations("clinic.doctorStatus");
  const locale = useLocale();
  const time = (iso: string) => formatClinicTime(iso, locale);

  return (
    <Card className="mt-6">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="flex items-center gap-2 text-base font-bold text-text">
          <Stethoscope aria-hidden className="size-4 text-primary-700" />
          {t("heading")}
        </h2>
        <small className="text-xs text-text-muted">{t("hint")}</small>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {doctors.map((doc) => {
          const tone = TONE[doc.status];
          const detail =
            doc.status === "running_late" && doc.minutes
              ? t("lateBy", { minutes: doc.minutes })
              : doc.status === "prayer_break" && doc.minutes && doc.since
                ? t("backAround", { time: time(new Date(Date.parse(doc.since) + doc.minutes * 60_000).toISOString()) })
                : null;
          // Worth texting: running late, someone to tell, and not told about this much delay yet.
          const canText =
            canMessage &&
            doc.status === "running_late" &&
            !!doc.minutes &&
            doc.reachable > 0 &&
            (doc.delayNotifiedMinutes ?? 0) < doc.minutes;
          return (
            <li
              key={doc.practitionerId}
              data-doctor={doc.practitionerId}
              className="flex flex-col gap-2 rounded-lg border border-border p-3"
            >
              <div className="flex items-center gap-2">
                {doc.tokenPrefix && (
                  <bdi
                    dir="ltr"
                    className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary-50 text-sm font-bold text-primary-800"
                  >
                    {doc.tokenPrefix}
                  </bdi>
                )}
                <b className="min-w-0 flex-1 truncate font-semibold text-text">{doc.fullName}</b>
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span
                  data-status={doc.status}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${tone.pill}`}
                >
                  <span aria-hidden className={`size-1.5 rounded-full ${tone.dot}`} />
                  {t(`statuses.${doc.status}`)}
                </span>
                {detail && <span className="text-xs font-semibold text-text">{detail}</span>}
                {doc.since && doc.status !== "available" && (
                  <small className="text-xs text-text-muted">
                    {t("since", { time: time(doc.since) })}
                  </small>
                )}
              </div>
              <small className="text-xs text-text-muted">{t("stillToSee", { count: doc.stillToSee })}</small>
              {doc.status === "running_late" && doc.stillToSee > doc.reachable && (
                <small className="text-xs text-text-muted">
                  {t("unreachable", { count: doc.stillToSee - doc.reachable })}
                </small>
              )}
              {doc.delayNotifiedAt && doc.delayNotifiedMinutes && (
                <small className="flex items-center gap-1 text-xs text-text-muted">
                  <MessageSquareText aria-hidden className="size-3.5" />
                  {t("notifiedAt", { time: time(doc.delayNotifiedAt), minutes: doc.delayNotifiedMinutes })}
                </small>
              )}
              <div className="mt-auto flex flex-wrap items-center gap-x-4">
                <Modal
                  trigger={t("change")}
                  triggerVariant="link"
                  title={t("dialogTitle", { name: doc.fullName })}
                  description={t("dialogDescription")}
                  formAction={setStatusAction}
                  submitLabel={t("save")}
                >
                  <StatusFields key={`${doc.status}-${doc.minutes}`} doctor={doc} canMessage={canMessage} />
                </Modal>
                {canText && (
                  <Modal
                    trigger={
                      <>
                        <MessageSquareText aria-hidden className="size-3.5" />
                        {t("textPatients")}
                      </>
                    }
                    triggerVariant="link"
                    title={t("notifyTitle", { name: doc.fullName })}
                    formAction={notifyAction}
                    submitLabel={t("notifySubmit")}
                  >
                    <input type="hidden" name="practitionerId" value={doc.practitionerId} />
                    <input type="hidden" name="minutes" value={doc.minutes ?? ""} />
                    <p className="text-sm text-text">
                      {t("notifyBody", { count: doc.reachable, name: doc.fullName, minutes: doc.minutes ?? 0 })}
                    </p>
                    {doc.stillToSee > doc.reachable && (
                      <p className="mt-2 text-xs text-text-muted">
                        {t("unreachable", { count: doc.stillToSee - doc.reachable })}
                      </p>
                    )}
                  </Modal>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** The status dialog's fields: the minutes and the texts follow the chosen status. */
function StatusFields({ doctor, canMessage }: { doctor: DoctorStatusRow; canMessage: boolean }) {
  const t = useTranslations("clinic.doctorStatus");
  const [status, setStatus] = useState<DoctorStatus>(doctor.status);
  const minutesFor = (s: DoctorStatus) => (s === doctor.status ? doctor.minutes : null);
  const late = status === "running_late";
  const onBreak = status === "prayer_break";

  return (
    <div className="flex flex-col gap-5">
      <input type="hidden" name="practitionerId" value={doctor.practitionerId} />
      <fieldset>
        <legend className="mb-2 text-sm font-semibold text-text">{t("statusLabel")}</legend>
        <div className="flex flex-wrap gap-2">
          {DOCTOR_STATUS.map((s) => (
            <label key={s}>
              <input
                type="radio"
                name="status"
                value={s}
                checked={status === s}
                onChange={() => setStatus(s)}
                className="peer sr-only"
              />
              <span className={chip}>
                <span aria-hidden className={`size-2 rounded-full ${TONE[s].dot}`} />
                {t(`statuses.${s}`)}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {(late || onBreak) && (
        <label className="flex max-w-60 flex-col gap-1.5 text-sm font-semibold text-text">
          {late ? t("lateMinutesLabel") : t("breakMinutesLabel")}
          <select
            key={status}
            name="minutes"
            required={late}
            defaultValue={minutesFor(status) ?? (late ? 15 : "")}
            className={selectClasses}
          >
            {onBreak && <option value="">{t("notSure")}</option>}
            {(late ? LATE_MINUTES : BREAK_MINUTES).map((m) => (
              <option key={m} value={m}>
                {t("minutesOption", { minutes: m })}
              </option>
            ))}
          </select>
        </label>
      )}

      {late && canMessage && doctor.reachable > 0 && (
        <label className="flex items-start gap-3 rounded-lg border border-border p-3">
          <input type="checkbox" name="notify" defaultChecked className="mt-0.5 size-4 accent-primary-700" />
          <span className="text-sm">
            <b className="block font-semibold text-text">{t("notifyLabel", { count: doctor.reachable })}</b>
            <small className="text-xs text-text-muted">
              {t("notifyHint")}
              {doctor.stillToSee > doctor.reachable &&
                ` ${t("unreachable", { count: doctor.stillToSee - doctor.reachable })}`}
            </small>
          </span>
        </label>
      )}
    </div>
  );
}
