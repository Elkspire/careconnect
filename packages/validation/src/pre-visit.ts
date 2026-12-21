import { z } from "zod";
import { PRE_VISIT_SYMPTOM } from "@careconnect/shared-types";

/** Free text; empty means there's nothing to say. */
const answer = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

/** What the patient tells the doctor before the visit. Sending it again replaces it. */
export const preVisitFormSchema = z
  .object({
    symptoms: z
      .array(z.enum(PRE_VISIT_SYMPTOM))
      .max(PRE_VISIT_SYMPTOM.length)
      .transform((s) => [...new Set(s)]),
    otherSymptoms: answer(300),
    seenBefore: z.boolean(),
    /** Anything specific they want to discuss. */
    discuss: answer(500),
    longTermConditions: answer(500),
    medicines: answer(1000),
    allergies: answer(500),
  })
  .refine((v) => v.symptoms.length > 0 || v.otherSymptoms !== null, {
    message: "Pick a symptom or describe one",
    path: ["symptoms"],
  });
export type PreVisitFormInput = z.input<typeof preVisitFormSchema>;
export type PreVisitFormAnswers = z.output<typeof preVisitFormSchema>;
