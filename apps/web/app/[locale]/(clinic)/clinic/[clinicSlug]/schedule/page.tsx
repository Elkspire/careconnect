import { Ban, Clock } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { VISIT_TYPE, type VisitType } from "@careconnect/shared-types";
import {
  MAX_SCHEDULE_BREAKS,
  WEEKDAY_KEYS,
  type ScheduleBreak,
  type WeekdayKey,
  type WeeklyTimings,
} from "@careconnect/validation";
import {
  getPractitionerConfig,
  listScheduleBlocks,
  type PractitionerConfig,
  type ScheduleBlock,
} from "@/lib/api/clinic";
import { resolveClinicStaffBySlug } from "@/lib/api/me";
import { clinicTodayIso, formatClinicDateTime, formatClinicTime } from "@/lib/format-time";
import {
  createScheduleBlockAction,
  deleteScheduleBlockAction,
  saveWorkingHoursAction,
} from "../../../actions";
import { PageHeader } from "@/components/ui/page-header";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Alert } from "@/components/ui/alert";
import { SubmitButton } from "@/components/ui/submit-button";
import { PractitionerSetupSteps } from "@/components/practitioner-setup-steps";
import { SITTING_OPTIONS, sittingOption } from "@/lib/schedule-sittings";

const inputClasses =
  "tap-target w-full rounded-md border border-border-strong px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const timeInputClasses =
  "tap-target w-[7.5rem] rounded-md border border-border-strong px-2 py-1.5 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const smallSelectClasses =
  "tap-target rounded-md border border-border-strong px-2 py-1.5 text-xs text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";
const primaryButtonClasses =
  "tap-target self-start rounded-md bg-primary-700 px-5 py-2.5 text-sm font-semibold text-text-on-primary transition hover:bg-primary-800";
const secondaryButtonClasses =
  "tap-target rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text transition hover:border-primary-500 hover:text-primary-700";

const SLOT_LENGTHS = [10, 15, 20, 30, 45, 60] as const;

// What a doctor who has never saved hours starts from: a typical Pakistani
// clinic split — late morning plus evening, six days a week. They still
// have to enter a fee and press Save before patients can book.
const DEFAULT_TIMINGS: WeeklyTimings = {
  mon: [{ start: "10:00", end: "14:00" }, { start: "17:00", end: "21:00" }],
  tue: [{ start: "10:00", end: "14:00" }, { start: "17:00", end: "21:00" }],
  wed: [{ start: "10:00", end: "14:00" }, { start: "17:00", end: "21:00" }],
  thu: [{ start: "10:00", end: "14:00" }, { start: "17:00", end: "21:00" }],
  fri: [{ start: "10:00", end: "13:00" }, { start: "17:00", end: "21:00" }],
  sat: [{ start: "10:00", end: "14:00" }],
  sun: [],
};

type T = Awaited<ReturnType<typeof getTranslations<"clinic.workingHours">>>;

/**
 * Owner-only: this doctor's own weekly hours and booking rules at this
 * clinic. Bookable slots are generated from exactly these settings (see
 * the API's availability.ts), and a doctor with none saved doesn't appear
 * in the directory at all — so this is what makes a newly registered
 * doctor bookable. Also the visit types offered and their fees, weekly
 * breaks, and one-off blocked time.
 */
export default async function ClinicSchedulePage(
  props: PageProps<"/[locale]/clinic/[clinicSlug]/schedule">,
) {
  const { locale, clinicSlug } = await props.params;
  const sp = await props.searchParams;
  const saved = sp.saved === "1";
  const error = typeof sp.error === "string" ? sp.error : undefined;
  const blockNote = sp.block === "added" || sp.block === "removed" ? sp.block : undefined;
  const blockError = typeof sp.blockError === "string" ? sp.blockError : undefined;

  const [t, tVisit, tBlocks, staffCtx] = await Promise.all([
    getTranslations("clinic.workingHours"),
    getTranslations("visitTypes"),
    getTranslations("clinic.blocks"),
    resolveClinicStaffBySlug(clinicSlug),
  ]);
  if (!staffCtx) {
    notFound();
  }
  if (staffCtx.role !== "owner") {
    return (
      <div className="max-w-xl">
        <Alert tone="warning" title={t("ownerOnly")} />
      </div>
    );
  }

  const config: PractitionerConfig | null = await getPractitionerConfig(staffCtx.clinicId);
  // Blocks belong to a practice: none until the hours are first saved.
  const blocks: ScheduleBlock[] = config ? await listScheduleBlocks(staffCtx.clinicId) : [];
  const timings = config?.timings ?? DEFAULT_TIMINGS;
  const offered = new Map(config?.visitTypes.map((v) => [v.visitType, v.fee]));
  const prepaid = new Set(config?.visitTypes.filter((v) => v.prepay).map((v) => v.visitType));
  const breaks = config?.breaks ?? [];
  // A few blank rows to add breaks into; saved ones come first.
  const breakRows: Array<ScheduleBreak | undefined> = Array.from(
    { length: Math.min(MAX_SCHEDULE_BREAKS, Math.max(3, breaks.length + 1)) },
    (_, i) => breaks[i],
  );
  const save = saveWorkingHoursAction.bind(null, locale, clinicSlug, staffCtx.clinicId);
  const addBlock = createScheduleBlockAction.bind(null, locale, clinicSlug, staffCtx.clinicId);
  const removeBlock = deleteScheduleBlockAction.bind(null, locale, clinicSlug, staffCtx.clinicId);
  const visitName = (type: VisitType) => tVisit(type);

  return (
    <div className="max-w-3xl">
      {config === null && <PractitionerSetupSteps current={2} />}
      <PageHeader icon={Clock} kicker="CareConnect" title={t("heading")} />
      <p className="-mt-2 mb-5 text-sm text-text-muted">{t("intro")}</p>

      {!config && (
        <div className="mb-4">
          <Alert tone="warning" title={t("notSetTitle")} description={t("notSetBody")} />
        </div>
      )}
      {saved && (
        <div className="mb-4">
          <Alert tone="success" title={t("saved")} />
        </div>
      )}
      {error && (
        <div className="mb-4">
          <Alert tone="danger" title={error} />
        </div>
      )}

      <form action={save} className="flex flex-col gap-6">
        <Card padding="lg">
          <h2 className="text-base font-bold text-text">{t("visitTypesHeading")}</h2>
          <p className="mt-1 text-xs text-text-muted">{t("visitTypesHint")}</p>
          <p className="mt-1 text-xs text-text-muted">{t("prepayHint")}</p>
          <div className="mt-4 flex flex-col divide-y divide-border">
            {VISIT_TYPE.map((type) => {
              // Never saved: in-clinic is ticked to start with.
              const on = config ? offered.has(type) : type === "in_clinic";
              return (
                <div key={type} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
                  <label className="flex w-40 shrink-0 items-center gap-2 text-sm font-medium text-text">
                    <input
                      type="checkbox"
                      name={`visit.${type}`}
                      defaultChecked={on}
                      className="size-4 accent-primary-600"
                    />
                    {visitName(type)}
                  </label>
                  <input
                    type="number"
                    name={`visit.${type}.fee`}
                    min={0}
                    step={50}
                    defaultValue={offered.get(type)}
                    placeholder={type === "in_clinic" ? "2500" : "1500"}
                    aria-label={t("feeFor", { type: visitName(type) })}
                    className={`${inputClasses} sm:max-w-[12rem]`}
                  />
                  <label className="flex items-center gap-2 text-sm text-text sm:ms-4">
                    <input
                      type="checkbox"
                      name={`visit.${type}.prepay`}
                      defaultChecked={prepaid.has(type)}
                      className="size-4 accent-primary-600"
                    />
                    {t("prepayLabel")}
                  </label>
                </div>
              );
            })}
          </div>
        </Card>

        <Card padding="lg">
          <h2 className="text-base font-bold text-text">{t("bookingHeading")}</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <FormField label={t("slotLengthLabel")} hint={t("slotLengthHint")}>
              <select
                name="slotLengthMinutes"
                defaultValue={config?.slotLengthMinutes ?? 20}
                className={inputClasses}
              >
                {SLOT_LENGTHS.map((m) => (
                  <option key={m} value={m}>
                    {t("minutes", { count: m })}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label={t("dailyCapLabel")} hint={t("dailyCapHint")}>
              <input
                type="number"
                name="dailyPatientCap"
                min={1}
                defaultValue={config?.dailyPatientCap ?? undefined}
                className={inputClasses}
              />
            </FormField>
            <FormField label={t("cancellationLabel")} hint={t("cancellationHint")}>
              <input
                type="number"
                name="cancellationWindowHours"
                min={0}
                max={168}
                required
                defaultValue={config?.cancellationWindowHours ?? 24}
                className={inputClasses}
              />
            </FormField>
          </div>
          <label className="mt-5 flex items-start gap-3 text-sm text-text">
            <input
              type="checkbox"
              name="isActive"
              defaultChecked={config?.isActive ?? true}
              className="mt-0.5 size-4 accent-primary-600"
            />
            <span>
              <span className="block font-medium">{t("activeLabel")}</span>
              <span className="block text-xs text-text-muted">{t("activeHint")}</span>
            </span>
          </label>
          <label className="mt-4 flex items-start gap-3 text-sm text-text">
            <input
              type="checkbox"
              name="requiresApproval"
              defaultChecked={config?.requiresApproval ?? false}
              className="mt-0.5 size-4 accent-primary-600"
            />
            <span>
              <span className="block font-medium">{t("approvalLabel")}</span>
              <span className="block text-xs text-text-muted">{t("approvalHint")}</span>
            </span>
          </label>
        </Card>

        <Card padding="lg">
          <h2 className="text-base font-bold text-text">{t("weekHeading")}</h2>
          <p className="mt-1 text-xs text-text-muted">{t("weekHint")}</p>
          <div className="mt-4 flex flex-col divide-y divide-border">
            {WEEKDAY_KEYS.map((day) => (
              <DayRow key={day} day={day} ranges={timings[day] ?? []} t={t} />
            ))}
          </div>
        </Card>

        <Card padding="lg">
          <h2 className="text-base font-bold text-text">{t("breaksHeading")}</h2>
          <p className="mt-1 text-xs text-text-muted">{t("breaksHint")}</p>
          <div className="mt-4 flex flex-col divide-y divide-border">
            {breakRows.map((b, i) => (
              <BreakRow key={i} n={i + 1} value={b} t={t} />
            ))}
          </div>
        </Card>

        <SubmitButton className={primaryButtonClasses}>
          {t("save")}
        </SubmitButton>
      </form>

      {config && (
        <section id="blocks" className="mt-8 scroll-mt-6">
          <Card padding="lg">
            <h2 className="flex items-center gap-2 text-base font-bold text-text">
              <Ban aria-hidden className="size-4 text-text-muted" />
              {tBlocks("heading")}
            </h2>
            <p className="mt-1 text-xs text-text-muted">{tBlocks("intro")}</p>

            {blockNote && (
              <div className="mt-4">
                <Alert tone="success" title={tBlocks(blockNote)} />
              </div>
            )}
            {blockError && (
              <div className="mt-4">
                <Alert tone="danger" title={blockError} />
              </div>
            )}

            {blocks.length === 0 ? (
              <p className="mt-4 text-sm text-text-muted">{tBlocks("none")}</p>
            ) : (
              <ul className="mt-4 flex flex-col divide-y divide-border rounded-md border border-border">
                {blocks.map((block) => (
                  <li key={block.id} className="flex flex-col gap-2 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-text">{block.reason}</p>
                        <p className="text-xs text-text-muted">{blockWhen(block, locale)}</p>
                      </div>
                      <form action={removeBlock}>
                        <input type="hidden" name="blockId" value={block.id} />
                        <SubmitButton
                          aria-label={tBlocks("removeLabel", { reason: block.reason })}
                          className={secondaryButtonClasses}
                        >
                          {tBlocks("remove")}
                        </SubmitButton>
                      </form>
                    </div>
                    {block.clashes.length > 0 && (
                      <div className="rounded-md bg-warning-bg px-3 py-2 text-xs text-warning-fg">
                        <p className="font-semibold">
                          {tBlocks("clashes", { count: block.clashes.length })}
                        </p>
                        <ul className="mt-1 list-disc ps-4">
                          {block.clashes.map((c) => (
                            <li key={c.appointmentId}>
                              {formatClinicTime(c.scheduledStart, locale)} · {c.patientName}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}

            <form action={addBlock} className="mt-5 grid gap-3 sm:grid-cols-[auto_auto_auto_1fr]">
              <FormField label={tBlocks("date")}>
                <input
                  type="date"
                  name="date"
                  required
                  min={clinicTodayIso()}
                  className={inputClasses}
                />
              </FormField>
              <FormField label={tBlocks("from")}>
                <input type="time" name="from" required className={timeInputClasses} />
              </FormField>
              <FormField label={tBlocks("to")}>
                <input type="time" name="to" required className={timeInputClasses} />
              </FormField>
              <FormField label={tBlocks("reason")}>
                <input
                  type="text"
                  name="reason"
                  required
                  maxLength={120}
                  placeholder={tBlocks("reasonPlaceholder")}
                  className={inputClasses}
                />
              </FormField>
              <SubmitButton className={`${primaryButtonClasses} justify-self-start sm:col-span-4`}>
                {tBlocks("add")}
              </SubmitButton>
            </form>
          </Card>
        </section>
      )}
    </div>
  );
}

const clinicDay = (iso: string) =>
  new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" });

/** "4 Dec 2026, 3:00 pm – 5:00 pm", or both dates when it runs overnight. */
function blockWhen(block: ScheduleBlock, locale: string): string {
  const end =
    clinicDay(block.startsAt) === clinicDay(block.endsAt)
      ? formatClinicTime(block.endsAt, locale)
      : formatClinicDateTime(block.endsAt, locale);
  return `${formatClinicDateTime(block.startsAt, locale)} – ${end}`;
}

function DayRow({
  day,
  ranges,
  t,
}: {
  day: WeekdayKey;
  ranges: WeeklyTimings[WeekdayKey];
  t: T;
}) {
  return (
    <div className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start">
      <label className="flex w-36 shrink-0 items-center gap-2 pt-1.5 text-sm font-medium text-text">
        <input
          type="checkbox"
          name={`${day}.open`}
          defaultChecked={ranges.length > 0}
          className="size-4 accent-primary-600"
        />
        {t(`days.${day}`)}
      </label>
      <div className="flex flex-wrap items-start gap-x-5 gap-y-3">
        {[1, 2].map((n) => {
          const range = ranges[n - 1];
          return (
            <div key={n} className="flex flex-col gap-1.5">
              <div className="flex items-center gap-1.5">
                <input
                  type="time"
                  name={`${day}.start${n}`}
                  defaultValue={range?.start}
                  aria-label={t("rangeStart", { day: t(`days.${day}`), n })}
                  className={timeInputClasses}
                />
                <span className="text-xs text-text-muted">–</span>
                <input
                  type="time"
                  name={`${day}.end${n}`}
                  defaultValue={range?.end}
                  aria-label={t("rangeEnd", { day: t(`days.${day}`), n })}
                  className={timeInputClasses}
                />
              </div>
              <select
                name={`${day}.types${n}`}
                defaultValue={sittingOption(range?.visitTypes)}
                aria-label={t("sittingTypes", { day: t(`days.${day}`), n })}
                className={smallSelectClasses}
              >
                {SITTING_OPTIONS.map((option) => (
                  <option key={option.key} value={option.key}>
                    {t(option.label)}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function BreakRow({ n, value, t }: { n: number; value: ScheduleBreak | undefined; t: T }) {
  return (
    <fieldset className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-end gap-3">
        <FormField label={t("breakName")}>
          <input
            type="text"
            name={`break${n}.label`}
            maxLength={60}
            defaultValue={value?.label}
            placeholder={n === 1 ? t("breakNamePlaceholder") : undefined}
            className={`${inputClasses} sm:w-56`}
          />
        </FormField>
        <FormField label={t("breakFrom")}>
          <input
            type="time"
            name={`break${n}.start`}
            defaultValue={value?.start}
            className={timeInputClasses}
          />
        </FormField>
        <FormField label={t("breakTo")}>
          <input
            type="time"
            name={`break${n}.end`}
            defaultValue={value?.end}
            className={timeInputClasses}
          />
        </FormField>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-xs font-medium text-text-muted">{t("breakDays")}</span>
        {WEEKDAY_KEYS.map((day) => (
          <label key={day} className="flex items-center gap-1 text-xs text-text">
            <input
              type="checkbox"
              name={`break${n}.${day}`}
              // A new break starts on Monday to Saturday.
              defaultChecked={value ? value.days.includes(day) : day !== "sun"}
              aria-label={t("breakDay", { day: t(`days.${day}`), n })}
              className="size-3.5 accent-primary-600"
            />
            {t(`daysShort.${day}`)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
