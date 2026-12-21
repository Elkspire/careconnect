import { z } from "zod";
import type { RedFlagSymptom } from "@careconnect/shared-types";
import { VITAL_BOUNDS, VITAL_MEASURES, type VitalMeasure } from "./vitals";

export const ALERT_RULE_KIND = ["reading", "weight_gain", "missed_doses"] as const;
export type AlertRuleKind = (typeof ALERT_RULE_KIND)[number];
export const ALERT_DIRECTION = ["above", "below"] as const;
export type AlertDirection = (typeof ALERT_DIRECTION)[number];

/** Enough for any practice; stops a runaway script. */
export const MAX_ALERT_RULES = 50;

const readingRule = z.object({
  kind: z.literal("reading"),
  measure: z.enum(VITAL_MEASURES),
  direction: z.enum(ALERT_DIRECTION),
  threshold: z.number(),
  /** This check and the ones before it, all past the threshold. */
  checks: z.number().int().min(1).max(3),
  /** A resting adult's pulse or blood pressure says nothing about a child's. */
  adultsOnly: z.boolean(),
});

/** One of a practice's own alert rules. */
export const alertRuleSchema = z
  .discriminatedUnion("kind", [
    readingRule,
    /** This many kilograms up on their lowest weight of the last `days` days. */
    z.object({
      kind: z.literal("weight_gain"),
      threshold: z.number().min(0.5).max(20).multipleOf(0.1),
      days: z.number().int().min(1).max(30),
    }),
    /** No dose of a medicine checked off on this many due days in a row. */
    z.object({ kind: z.literal("missed_doses"), days: z.number().int().min(2).max(14) }),
  ])
  .superRefine((rule, ctx) => {
    if (rule.kind !== "reading") return;
    const { min, max, whole } = VITAL_BOUNDS[rule.measure];
    if (rule.threshold < min || rule.threshold > max || (whole && !Number.isInteger(rule.threshold))) {
      ctx.addIssue({ code: "custom", path: ["threshold"], message: `Must be between ${min} and ${max}` });
    }
  });
export type AlertRuleInput = z.infer<typeof alertRuleSchema>;

export const saveAlertRuleSchema = z.object({ rule: alertRuleSchema, enabled: z.boolean().default(true) });
export type SaveAlertRuleInput = z.infer<typeof saveAlertRuleSchema>;

/** The built-in alert: a reading outside the patient's targets or the usual ranges. */
export const alertDefaultsSchema = z.object({ outsideRange: z.boolean() });

/** A rule that was met, as it stood then, or a red flag the patient picked: what the alert says. */
export type AlertRuleHit =
  | {
      kind: "reading";
      measure: VitalMeasure;
      value: number;
      direction: AlertDirection;
      threshold: number;
      checks: number;
    }
  | { kind: "weight_gain"; value: number; gain: number; threshold: number; days: number }
  | { kind: "missed_doses"; drugName: string; days: number; since: string }
  /** On the pre-visit form; always alerts, whatever the rules. */
  | { kind: "red_flag"; symptom: RedFlagSymptom };

export const acknowledgeAlertSchema = z
  .object({
    /** What was done about it. */
    note: z.string().trim().max(500).optional(),
  })
  .default({});
