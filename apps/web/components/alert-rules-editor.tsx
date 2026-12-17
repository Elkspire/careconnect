"use client";

import {
  ALERT_DIRECTION,
  ALERT_RULE_KIND,
  VITAL_BOUNDS,
  VITAL_MEASURES,
  type AlertDirection,
  type AlertRuleInput,
  type AlertRuleKind,
  type SaveAlertRuleInput,
  type VitalMeasure,
} from "@careconnect/validation";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState, useTransition } from "react";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/overlay";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import type { AlertRule } from "@/lib/api/clinic";
import type { FormResult } from "@/lib/form-result";
import { MEASURE_UNIT } from "@/lib/readings";

const INPUT =
  "tap-target w-full rounded-md border border-border-strong bg-surface px-3 py-2 text-sm text-text focus:border-primary-600 focus:outline-2 focus:outline-offset-1 focus:outline-primary-600";

/** Where a new rule starts: a common limit for each measure, to change as needed. */
const START: Record<VitalMeasure, { direction: AlertDirection; threshold: number }> = {
  systolic: { direction: "above", threshold: 180 },
  diastolic: { direction: "above", threshold: 110 },
  pulse: { direction: "above", threshold: 120 },
  glucose: { direction: "above", threshold: 300 },
  spo2: { direction: "below", threshold: 92 },
  temperature: { direction: "above", threshold: 102 },
  weight: { direction: "below", threshold: 40 },
};
/** Adult limits say nothing about a child; these mean the same at any age. */
const ANY_AGE: readonly VitalMeasure[] = ["spo2", "temperature"];

function RuleFields({ rule }: { rule?: AlertRuleInput }) {
  const t = useTranslations("clinic.alertRules");
  const tVitals = useTranslations("clinic.vitals");
  const [kind, setKind] = useState<AlertRuleKind>(rule?.kind ?? "reading");
  const reading = rule?.kind === "reading" ? rule : undefined;
  const [measure, setMeasure] = useState<VitalMeasure>(reading?.measure ?? "systolic");
  const { min, max, whole } = VITAL_BOUNDS[measure];
  // The saved rule's own numbers, until another measure is picked.
  const start = reading?.measure === measure ? reading : START[measure];

  return (
    <div className="flex flex-col gap-4">
      <FormField label={t("kindLabel")}>
        <select
          name="kind"
          value={kind}
          onChange={(e) => setKind(e.target.value as AlertRuleKind)}
          className={INPUT}
        >
          {ALERT_RULE_KIND.map((k) => (
            <option key={k} value={k}>
              {t(`kind.${k}`)}
            </option>
          ))}
        </select>
      </FormField>

      {kind === "reading" && (
        <>
          <FormField label={t("measureLabel")}>
            <select
              name="measure"
              value={measure}
              onChange={(e) => setMeasure(e.target.value as VitalMeasure)}
              className={INPUT}
            >
              {VITAL_MEASURES.map((m) => (
                <option key={m} value={m}>
                  {tVitals(`measures.${m}`)}
                </option>
              ))}
            </select>
          </FormField>
          <div key={measure} className="grid gap-4 sm:grid-cols-2">
            <FormField label={t("directionLabel")}>
              <select name="direction" defaultValue={start.direction} className={INPUT}>
                {ALERT_DIRECTION.map((d) => (
                  <option key={d} value={d}>
                    {t(`direction.${d}`)}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label={t("thresholdLabel", { unit: MEASURE_UNIT[measure] })}>
              <input
                name="threshold"
                type="number"
                required
                min={min}
                max={max}
                step={whole ? 1 : 0.1}
                defaultValue={start.threshold}
                className={INPUT}
              />
            </FormField>
          </div>
          <FormField label={t("checksLabel")} hint={t("checksHint")}>
            <select name="checks" defaultValue={reading?.checks ?? 1} className={INPUT}>
              {[1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  {t("checks", { count: n })}
                </option>
              ))}
            </select>
          </FormField>
          <label key={`adults-${measure}`} className="flex items-start gap-2 text-sm text-text">
            <input
              type="checkbox"
              name="adultsOnly"
              defaultChecked={reading?.measure === measure ? reading.adultsOnly : !ANY_AGE.includes(measure)}
              className="mt-0.5 size-4 accent-primary-600"
            />
            <span>
              {t("adultsOnly")}
              <span className="block text-xs text-text-muted">{t("adultsOnlyHint")}</span>
            </span>
          </label>
        </>
      )}

      {kind === "weight_gain" && (
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t("gainLabel")}>
            <input
              name="threshold"
              type="number"
              required
              min={0.5}
              max={20}
              step={0.1}
              defaultValue={rule?.kind === "weight_gain" ? rule.threshold : 2}
              className={INPUT}
            />
          </FormField>
          <FormField label={t("withinLabel")}>
            <input
              name="days"
              type="number"
              required
              min={1}
              max={30}
              defaultValue={rule?.kind === "weight_gain" ? rule.days : 7}
              className={INPUT}
            />
          </FormField>
        </div>
      )}

      {kind === "missed_doses" && (
        <FormField label={t("missedLabel")} hint={t("missedHint")}>
          <input
            name="days"
            type="number"
            required
            min={2}
            max={14}
            defaultValue={rule?.kind === "missed_doses" ? rule.days : 3}
            className={INPUT}
          />
        </FormField>
      )}
    </div>
  );
}

function ruleFrom(data: FormData): AlertRuleInput {
  const number = (key: string) => Number(data.get(key));
  switch (data.get("kind") as AlertRuleKind) {
    case "reading":
      return {
        kind: "reading",
        measure: data.get("measure") as VitalMeasure,
        direction: data.get("direction") as AlertDirection,
        threshold: number("threshold"),
        checks: number("checks"),
        adultsOnly: data.get("adultsOnly") === "on",
      };
    case "weight_gain":
      return { kind: "weight_gain", threshold: number("threshold"), days: number("days") };
    case "missed_doses":
      return { kind: "missed_doses", days: number("days") };
  }
}

/** The built-in alert's switch, and the practice's own rules: each can be switched off, changed or deleted. */
export function AlertRulesEditor({
  outsideRange,
  rules,
  saveDefaults,
  saveRule,
  deleteRule,
}: {
  outsideRange: boolean;
  rules: AlertRule[];
  saveDefaults: (outsideRange: boolean) => Promise<void>;
  saveRule: (ruleId: string | undefined, input: SaveAlertRuleInput) => Promise<FormResult>;
  deleteRule: (ruleId: string) => Promise<void>;
}) {
  const t = useTranslations("clinic.alertRules");
  const tVitals = useTranslations("clinic.vitals");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const describe = (rule: AlertRuleInput): { title: string; detail?: string } => {
    switch (rule.kind) {
      case "reading":
        return {
          title: t(`says.${rule.direction}`, {
            measure: tVitals(`measures.${rule.measure}`),
            // Isolated left to right, or Urdu reverses "89 %".
            threshold: `⁦${rule.threshold} ${MEASURE_UNIT[rule.measure]}⁩`,
          }),
          detail: [t("checks", { count: rule.checks }), rule.adultsOnly ? t("adultsOnly") : t("anyAge")].join(" · "),
        };
      case "weight_gain":
        return { title: t("says.weightGain", { gain: `⁦${rule.threshold} kg⁩`, days: rule.days }) };
      case "missed_doses":
        return { title: t("says.missedDoses", { days: rule.days }), detail: t("missedHint") };
    }
  };

  const row = (key: string, title: string, detail: string | undefined, on: boolean, toggle: () => void, actions?: ReactNode) => (
    <li key={key} data-rule={title} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1 basis-56">
        <p className={`text-sm font-semibold ${on ? "text-text" : "text-text-muted"}`}>{title}</p>
        {detail && <p className="text-xs text-text-muted rtl:leading-loose">{detail}</p>}
      </div>
      {actions}
      <ToggleSwitch checked={on} onChange={toggle} label={title} disabled={pending} />
    </li>
  );

  return (
    <div className="flex flex-col gap-6">
      <Card as="section" padding="lg">
        <h2 className="mb-3 text-base font-bold text-text">{t("builtInHeading")}</h2>
        <ul>
          {row("outside", t("outsideRange"), t("outsideRangeHint"), outsideRange, () =>
            startTransition(() => saveDefaults(!outsideRange)),
          )}
        </ul>
      </Card>

      <Card as="section" padding="lg">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold text-text">{t("ownHeading")}</h2>
          <Modal
            triggerVariant="primary"
            trigger={
              <>
                <Plus aria-hidden className="size-4" />
                {t("add")}
              </>
            }
            title={t("add")}
            formAction={(data) => saveRule(undefined, { rule: ruleFrom(data), enabled: true })}
            submitLabel={t("save")}
          >
            <RuleFields />
          </Modal>
        </div>
        {error && (
          <p role="alert" className="mb-3 text-sm font-medium text-danger-fg">
            {error}
          </p>
        )}
        {rules.length === 0 ? (
          <p className="text-sm text-text-muted">{t("empty")}</p>
        ) : (
          <ul className="divide-y divide-border">
            {rules.map(({ id, enabled, rule }) => {
              const { title, detail } = describe(rule);
              return row(
                id,
                title,
                detail,
                enabled,
                () =>
                  startTransition(async () => {
                    const result = await saveRule(id, { rule, enabled: !enabled });
                    setError(result.status === "error" ? result.message : null);
                  }),
                <div className="flex gap-4">
                  <Modal
                    triggerVariant="link"
                    trigger={
                      <>
                        {t("edit")} <span className="sr-only">{title}</span>
                      </>
                    }
                    title={t("editTitle")}
                    formAction={(data) => saveRule(id, { rule: ruleFrom(data), enabled })}
                    submitLabel={t("save")}
                  >
                    <RuleFields rule={rule} />
                  </Modal>
                  <Modal
                    triggerVariant="link"
                    trigger={
                      <>
                        {t("delete")} <span className="sr-only">{title}</span>
                      </>
                    }
                    title={t("deleteTitle")}
                    description={title}
                    formAction={() => deleteRule(id)}
                    submitLabel={t("delete")}
                    submitTone="danger"
                  >
                    <p className="text-sm text-text-muted">{t("deleteBody")}</p>
                  </Modal>
                </div>,
              );
            })}
          </ul>
        )}
      </Card>
      <p className="text-xs text-text-muted">{t("footer")}</p>
    </div>
  );
}
