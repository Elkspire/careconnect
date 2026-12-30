import { Logger, type Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  SOAP_SECTION_MAX,
  type PreVisitSymptom,
  type TranscriptLanguage,
} from '@careconnect/shared-types';
import type { VisitHistory } from '@careconnect/validation';

/** A drafted note, in SOAP order. */
export interface SoapSections {
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
}

/**
 * What a drafter is given: the visit's call transcript, the patient's
 * pre-visit answers and the history chips already picked. Never a name,
 * phone or ID number; speakers by role only. Vitals stay here too: the
 * service adds them to Objective itself.
 */
export interface SoapDraftInput {
  transcript: {
    role: 'doctor' | 'patient' | 'caregiver';
    lang: TranscriptLanguage;
    text: string;
  }[];
  preVisit: {
    symptoms: PreVisitSymptom[];
    otherSymptoms: string | null;
    seenBefore: boolean;
    discuss: string | null;
    longTermConditions: string | null;
    medicines: string | null;
    allergies: string | null;
  } | null;
  history: VisitHistory | null;
}

/**
 * Writes a SOAP draft: an adapter for one provider. None that uses a
 * language model is chosen yet. One is a class here and a setting
 * (SOAP_DRAFTER); until then the built-in outline sorts what was said
 * into the four sections, without rewriting any of it.
 *
 * An adapter is given a signal that aborts when its time is up
 * (SOAP_DRAFTER_TIMEOUT_MS) and should stop then; it's given up on either
 * way. What it throws is logged by its name only, never its message: an
 * error can quote what it was sent.
 */
export interface SoapDrafter {
  /** Kept with each draft and in the usage counts: what wrote it. */
  readonly name: string;
  draft(input: SoapDraftInput, signal: AbortSignal): Promise<SoapSections>;
}

/** An adapter's failure that is safe to log in full: a status, never content. */
export class SoapDrafterError extends Error {
  override name = 'SoapDrafterError';
}

/** How one attempt went. `reason` is safe to log: no patient data. */
export type DraftAttempt =
  | { outcome: 'drafted'; sections: SoapSections; ms: number }
  | { outcome: 'failed' | 'timed_out'; reason: string; ms: number };

const SECTION_KEYS = ['subjective', 'objective', 'assessment', 'plan'] as const;
const isSections = (value: unknown): value is SoapSections =>
  typeof value === 'object' &&
  value !== null &&
  SECTION_KEYS.every(
    (key) => typeof (value as Record<string, unknown>)[key] === 'string',
  );

/**
 * Runs an adapter, giving up after `timeoutMs`; never throws. An answer
 * that isn't four sections of text counts as a failure.
 */
export async function runDrafter(
  drafter: SoapDrafter,
  input: SoapDraftInput,
  timeoutMs: number,
): Promise<DraftAttempt> {
  const controller = new AbortController();
  const started = Date.now();
  const ms = () => Date.now() - started;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outOfTime = new Promise<'timed_out'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve('timed_out');
    }, timeoutMs);
  });
  try {
    const result = await Promise.race([
      drafter.draft(input, controller.signal),
      outOfTime,
    ]);
    if (result === 'timed_out') {
      return { outcome: 'timed_out', reason: 'timeout', ms: ms() };
    }
    if (!isSections(result)) {
      return { outcome: 'failed', reason: 'not four sections', ms: ms() };
    }
    return { outcome: 'drafted', sections: result, ms: ms() };
  } catch (err) {
    const reason =
      err instanceof SoapDrafterError
        ? err.message
        : err instanceof Error
          ? err.name
          : 'unknown';
    return {
      outcome: controller.signal.aborted ? 'timed_out' : 'failed',
      reason,
      ms: ms(),
    };
  } finally {
    clearTimeout(timer);
  }
}

const words = (slug: string) => slug.replace(/_/g, ' ');
const ROLE = { doctor: 'Doctor', patient: 'Patient', caregiver: 'Caregiver' };

// What a doctor's line is about, by its words. English and Urdu.
const EXAM =
  /\b(exam\w*|blood pressure|bp|pulse|temperature|chest (is )?clear|tender\w*|swell\w*|rash|looks?|listen\w*|heart sounds?|abdomen (is )?soft)\b|معائنہ|نبض/i;
const ASSESSMENT =
  /\b(likely|probably|diagnos\w*|i think|seems?|looks like|impression|suspect\w*|could be|consistent with)\b|شاید|لگتا ہے|تشخیص/i;
const PLAN =
  /\b(prescrib\w*|start\w*|stop\w*|take|tablets?|capsules?|syrup|mg|twice|daily|test\w*|scan|x-?ray|refer\w*|follow[- ]?up|come back|review|rest|drink|avoid|advice|advis\w*)\b|دوا|گولی|ٹیسٹ|دوبارہ|روزانہ|پرہیز/i;

/** At most the section's limit, cut at a line where it can be. */
export function clip(text: string): string {
  if (text.length <= SOAP_SECTION_MAX) return text;
  const cut = text.slice(0, SOAP_SECTION_MAX);
  const at = cut.lastIndexOf('\n');
  return (at > SOAP_SECTION_MAX / 2 ? cut.slice(0, at) : cut).trimEnd();
}

/**
 * The built-in drafter: no model, nothing leaves the server. Subjective is
 * the pre-visit answers, the history chips and what the patient and their
 * caregivers said; the doctor's own lines go to Objective, Assessment or
 * Plan by their words. Lines are kept word for word, in the language they
 * were spoken.
 */
export class OutlineSoapDrafter implements SoapDrafter {
  readonly name = 'local';

  draft({ transcript, preVisit, history }: SoapDraftInput) {
    const subjective: string[] = [];
    if (preVisit) {
      const listed = [
        ...preVisit.symptoms.map(words),
        ...(preVisit.otherSymptoms ? [preVisit.otherSymptoms] : []),
      ];
      if (listed.length) {
        subjective.push(`Pre-visit form: ${listed.join(', ')}.`);
      }
      subjective.push(
        preVisit.seenBefore
          ? 'Seen before for this.'
          : 'Not seen before for this.',
      );
      if (preVisit.discuss)
        subjective.push(`Wants to discuss: ${preVisit.discuss}`);
      if (preVisit.longTermConditions)
        subjective.push(`Long-term conditions: ${preVisit.longTermConditions}`);
      if (preVisit.medicines)
        subjective.push(`Medicines: ${preVisit.medicines}`);
      if (preVisit.allergies)
        subjective.push(`Allergies: ${preVisit.allergies}`);
    }
    if (history?.symptoms.length) {
      subjective.push(
        [
          `History: ${history.symptoms.map(words).join(', ')}`,
          history.onset && `${history.onset} onset`,
          history.timing.length && history.timing.map(words).join(', '),
        ]
          .filter(Boolean)
          .join('; ') + '.',
      );
    }

    const objective: string[] = [];
    const assessment: string[] = [];
    const plan: string[] = [];
    for (const line of transcript) {
      const text = line.text.trim();
      if (!text) continue;
      if (line.role !== 'doctor') {
        subjective.push(`${ROLE[line.role]}: ${text}`);
      } else if (ASSESSMENT.test(text)) {
        assessment.push(text);
      } else if (PLAN.test(text)) {
        plan.push(text);
      } else if (EXAM.test(text)) {
        objective.push(text);
      }
      // Anything else the doctor said is a question or small talk: left out.
    }

    const section = (lines: string[]) => clip(lines.join('\n'));
    return Promise.resolve({
      subjective: section(subjective),
      objective: section(objective),
      assessment: section(assessment),
      plan: section(plan),
    });
  }
}

/**
 * A drafting service of the clinic's own choosing behind one URL: it is
 * sent the input as JSON (POST, with SOAP_DRAFTER_KEY as a bearer token if
 * set) and answers with the four sections as JSON. A gateway in front of a
 * model, or a hosted one, fits here without a class of its own.
 */
export class HttpSoapDrafter implements SoapDrafter {
  readonly name = 'http';

  constructor(
    private readonly url: string,
    private readonly key: string | undefined,
  ) {}

  async draft(input: SoapDraftInput, signal: AbortSignal) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.key && { authorization: `Bearer ${this.key}` }),
      },
      body: JSON.stringify(input),
      signal,
    });
    // The status only: the body may quote what it was sent.
    if (!res.ok) throw new SoapDrafterError(`status ${res.status}`);
    return (await res.json()) as SoapSections;
  }
}

export const SOAP_DRAFTER = Symbol('SOAP_DRAFTER');

/** How long a drafter has (SOAP_DRAFTER_TIMEOUT_MS): 20 s unless set, 1 to 120 s. */
export function drafterTimeoutMs(config: ConfigService): number {
  const set = Number(config.get<string>('SOAP_DRAFTER_TIMEOUT_MS'));
  return Number.isFinite(set) && set > 0
    ? Math.min(Math.max(Math.round(set), 1000), 120_000)
    : 20_000;
}

/**
 * SOAP_DRAFTER: "local" (the outline), "http" (SOAP_DRAFTER_URL) or
 * "none". Unset, the outline is on outside production and off in it,
 * until a provider is chosen. Each branch's owner still turns AI notes on
 * for their branch.
 */
export const soapDrafterFactory: Provider = {
  provide: SOAP_DRAFTER,
  inject: [ConfigService],
  useFactory: (config: ConfigService): SoapDrafter | null => {
    const production = config.get<string>('NODE_ENV') === 'production';
    const chosen =
      config.get<string>('SOAP_DRAFTER')?.trim() ||
      (production ? 'none' : 'local');
    switch (chosen) {
      // A provider goes here, e.g. case 'claude': return new ClaudeSoapDrafter(...)
      case 'local':
        return new OutlineSoapDrafter();
      case 'http': {
        const url = config.get<string>('SOAP_DRAFTER_URL')?.trim() ?? '';
        let ok = false;
        try {
          const protocol = new URL(url).protocol;
          // Patient data never goes over plain HTTP in production.
          ok = protocol === 'https:' || (!production && protocol === 'http:');
        } catch {
          ok = false;
        }
        if (!ok) {
          new Logger('SoapDrafter').error(
            `SOAP_DRAFTER is "http" but SOAP_DRAFTER_URL is not a usable ${production ? 'https ' : ''}URL: drafting is off`,
          );
          return null;
        }
        return new HttpSoapDrafter(
          url,
          config.get<string>('SOAP_DRAFTER_KEY')?.trim() || undefined,
        );
      }
      case 'none':
        return null;
      default:
        new Logger('SoapDrafter').error(
          `SOAP_DRAFTER "${chosen}" is not one we know: drafting is off`,
        );
        return null;
    }
  },
};
