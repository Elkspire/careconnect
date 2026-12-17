/**
 * Puts a prescription line's directions into Urdu for the patient: "1
 * tablet", "1+0+1", "after meals", "5 days" becomes
 * "صبح ایک گولی، رات کو ایک گولی، کھانے کے بعد، 5 دن تک".
 *
 * Fixed phrases only, never a guess. A dose or frequency it can't read
 * means no Urdu at all, since half a dose instruction is worse than none.
 * Anything else it can't read is left out and named in `unread`, so the
 * prescriber can add it. They see the Urdu before it goes out.
 */

export interface Directions {
  drugName?: string | null;
  dosage?: string | null;
  frequency?: string | null;
  duration?: string | null;
  instructions?: string | null;
}
export type DirectionsPart = "dosage" | "frequency" | "duration" | "instructions";
export interface UrduDirections {
  text: string | null;
  /** Filled in, but not in the Urdu. */
  unread: DirectionsPart[];
}

const clean = (text: string | null | undefined) =>
  (text ?? "")
    .toLowerCase()
    .replace(/½/g, "0.5")
    .replace(/\b1\/2\b/g, "0.5")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.$/, "");

const NUMBER_WORDS: Record<string, number> = { half: 0.5, one: 1, two: 2, three: 3, four: 4 };
const URDU_NUMBERS = ["", "ایک", "دو", "تین", "چار", "پانچ", "چھ", "سات", "آٹھ", "نو", "دس"];
const number = (n: number) => URDU_NUMBERS[n] || String(n);

// ---- dose ----

interface Form {
  match: RegExp;
  one: string;
  many: string;
  /** "Half a …", for forms that can be halved. */
  half?: string;
  oneAndAHalf?: string;
  /** Always in digits: "5 ملی لیٹر". */
  digits?: boolean;
}
const TABLET: Form = {
  match: /^(tabs?|tablets?|pills?)$/,
  one: "گولی",
  many: "گولیاں",
  half: "آدھی گولی",
  oneAndAHalf: "ڈیڑھ گولی",
};
const CAPSULE: Form = { match: /^(caps?|capsules?)$/, one: "کیپسول", many: "کیپسول" };
const FORMS: Form[] = [
  TABLET,
  CAPSULE,
  { match: /^(ml|mls|millilit(er|re)s?)$/, one: "ملی لیٹر", many: "ملی لیٹر", digits: true },
  {
    match: /^(tsp|teaspoons?|teaspoonfuls?)$/,
    one: "چائے کا چمچ",
    many: "چائے کے چمچ",
    half: "آدھا چائے کا چمچ",
    oneAndAHalf: "ڈیڑھ چائے کا چمچ",
  },
  { match: /^(tbsp|tablespoons?|tablespoonfuls?)$/, one: "کھانے کا چمچ", many: "کھانے کے چمچ" },
  { match: /^(drops?)$/, one: "قطرہ", many: "قطرے" },
  { match: /^(puffs?)$/, one: "پف", many: "پف" },
  { match: /^(sprays?)$/, one: "سپرے", many: "سپرے" },
  { match: /^(sachets?)$/, one: "ساشے", many: "ساشے" },
  { match: /^(inj|injections?)$/, one: "ٹیکہ", many: "ٹیکے" },
  { match: /^(units?|iu)$/, one: "یونٹ", many: "یونٹ", digits: true },
];
/** When the form isn't given: "one dose". */
const DOSE: Form = { match: /^$/, one: "خوراک", many: "خوراکیں" };

/** "دو گولیاں", or null for an amount that can't be said (half a capsule). */
function amount(n: number, form: Form): string | null {
  if (form.digits) return `${n} ${form.many}`;
  if (n === 0.5) return form.half ?? null;
  if (n === 1.5) return form.oneAndAHalf ?? null;
  if (!Number.isInteger(n) || n < 1) return null;
  return `${number(n)} ${n === 1 ? form.one : form.many}`;
}

/** A strength says which medicine it is, not how many to take. "20 units" does, so it stays. */
const STRENGTH = /\b(\d+\s*\/\s*)?\d+(\.\d+)?\s*(mg|mcg|µg|g|gm|%)(\s*\/\s*(\d+(\.\d+)?\s*)?(ml|puff|dose))?(?![a-z])/g;

/** How many, of what. Either can be missing; null if it says something else. */
function readDose(dosage: string): { count: number | null; form: Form | null } | null {
  const left = dosage.replace(STRENGTH, " ").replace(/[()]/g, " ").replace(/\s+/g, " ").trim();
  if (!left) return { count: null, form: null };
  // "1" on its own. Not "500", which is a strength without its unit.
  if (/^(0\.5|1|1\.5|2|3|4)$/.test(left)) return { count: Number(left), form: null };
  const m = /^(?:(\d+(?:\.\d+)?|half|one|two|three|four)(?: an?)? ?)?([a-z]+)$/.exec(left);
  const form = m && FORMS.find((f) => f.match.test(m[2]!));
  if (!form) return null;
  const count = m[1] ? (NUMBER_WORDS[m[1]] ?? Number(m[1])) : null;
  return { count, form };
}

/** "Tab Panadol", "Panadol tablet". */
function formInName(drugName: string): Form | null {
  const inName = drugName.split(/[^a-z]+/);
  return [TABLET, CAPSULE].find((f) => inName.some((w) => f.match.test(w))) ?? null;
}

// ---- frequency ----

const PER_DAY: Array<[RegExp, string]> = [
  [/^(od|qd|o\.d|daily|once daily|once a day|once per day|one time a day|1 time a day|every day)$/, "دن میں ایک بار"],
  [/^(bd|bid|b\.d|b\.i\.d|twice daily|twice a day|two times a day|2 times a day|2 times daily)$/, "دن میں دو بار"],
  [/^(tds|tid|t\.d\.s|t\.i\.d|thrice daily|thrice a day|three times a day|three times daily|3 times a day|3 times daily)$/, "دن میں تین بار"],
  [/^(qid|qds|four times a day|four times daily|4 times a day|4 times daily)$/, "دن میں چار بار"],
  [/^(hs|h\.s|od hs|at bedtime|bedtime|before bed)$/, "روزانہ سوتے وقت"],
  [/^(at night|every night|nightly|night|once at night)$/, "رات کو"],
  [/^(in the morning|every morning|morning|once in the morning)$/, "صبح"],
  [/^(in the evening|every evening|evening)$/, "شام کو"],
  [/^(morning and night|morning and evening|morning & night|morning & evening)$/, ""],
  [/^(alternate days?|on alternate days|every other day)$/, "ایک دن چھوڑ کر"],
  [/^(weekly|once weekly|once a week|every week)$/, "ہفتے میں ایک بار"],
  [/^(monthly|once monthly|once a month|every month)$/, "مہینے میں ایک بار"],
  [/^(stat|immediately)$/, "فوراً ایک بار"],
];
const AS_NEEDED = /(^| |, ?)\(?(sos|prn|p\.r\.n|as needed|when needed|if needed|as required|when required)\)?$/;
const SLOTS: Record<number, string[]> = {
  3: ["صبح", "دوپہر کو", "رات کو"],
  4: ["صبح", "دوپہر کو", "شام کو", "رات کو"],
};

/** "1+0+1", "1×0×1", "1-0-1-1": how many at each time of day. */
function readSlots(frequency: string): number[] | null {
  const m = /^(\d(?:\.5)?)([+x×*–-])(\d(?:\.5)?)\2(\d(?:\.5)?)(?:\2(\d(?:\.5)?))?$/.exec(frequency.replace(/ /g, ""));
  if (!m) return null;
  const counts = [m[1], m[3], m[4], m[5]].filter((c) => c !== undefined).map(Number);
  return counts.some((c) => c > 0) ? counts : null;
}

/** The dose and when to take it, or which of the two can't be read. */
function readSchedule(d: Directions): { text: string } | { unread: DirectionsPart } {
  const dose = readDose(clean(d.dosage));
  if (!dose) return { unread: "dosage" };
  const full = clean(d.frequency);
  const asNeeded = AS_NEEDED.test(full);
  const frequency = full.replace(AS_NEEDED, "").trim();
  const prefix = asNeeded ? "ضرورت پڑنے پر " : "";

  const slots = readSlots(frequency);
  if (slots) {
    // "2 tablets" with "1+0+1" is two each time; with "2+0+1" it contradicts itself.
    const count = dose.count ?? 1;
    if (count !== 1 && slots.some((s) => s !== 0 && s !== 1)) return { unread: "frequency" };
    const form = dose.form ?? formInName(clean(d.drugName)) ?? DOSE;
    const times = SLOTS[slots.length]!;
    const parts = slots.flatMap((s, i) => {
      if (s === 0) return [];
      const each = amount(s * count, form);
      return [each && `${times[i]} ${each}`];
    });
    if (parts.some((p) => p === null)) return { unread: "dosage" };
    return { text: prefix + parts.join("، ") };
  }

  let each = "";
  if (dose.count !== null) {
    const said = amount(dose.count, dose.form ?? formInName(clean(d.drugName)) ?? DOSE);
    if (!said) return { unread: "dosage" };
    each = ` ${said}`;
  }
  if (!frequency && asNeeded) return { text: `ضرورت پڑنے پر${each}` };
  const hours = /^(?:every (\d{1,2}) (?:hours?|hrs?)|q ?(\d{1,2}) ?h|(\d{1,2}) hourly)$/.exec(frequency);
  const everyHours = hours && Number(hours[1] ?? hours[2] ?? hours[3]);
  if (everyHours && everyHours <= 48) return { text: `${prefix}ہر ${everyHours} گھنٹے بعد${each}` };
  const match = PER_DAY.find(([pattern]) => pattern.test(frequency));
  if (!match) return { unread: "frequency" };
  if (match[1]) return { text: `${prefix}${match[1]}${each}` };
  const second = frequency.endsWith("evening") ? "شام کو" : "رات کو";
  return { text: each ? `${prefix}صبح${each}، ${second}${each}` : `${prefix}صبح اور ${second}` };
}

// ---- the rest ----

function readDuration(duration: string): string | null {
  if (/^(continue|ongoing|long ?term|to continue)$/.test(duration)) return "جاری رکھیں";
  const m = /^(?:for )?(\d{1,3}|one|two|three|four) ?(days?|d|weeks?|wks?|months?|years?)$/.exec(duration);
  if (!m) return null;
  const n = NUMBER_WORDS[m[1]!] ?? Number(m[1]);
  if (n < 1) return null;
  const unit = { d: "دن", w: "ہفتے", m: "مہینے", y: "سال" }[m[2]![0] as "d" | "w" | "m" | "y"];
  return `${n === 1 ? "ایک" : n} ${unit} تک`;
}

const INSTRUCTIONS: Array<[RegExp, string]> = [
  [/^(p\.?c|after (a |each |every )?(meals?|food|eating))$/, "کھانے کے بعد"],
  [/^(a\.?c|before (a |each |every )?(meals?|food|eating))$/, "کھانے سے پہلے"],
  [/^(with (a |each |every )?(meals?|food))$/, "کھانے کے ساتھ"],
  [/^(on an? |on )?empty stomach$/, "خالی پیٹ"],
  [/^(at bedtime|before bed|before sleep|before sleeping)$/, "سوتے وقت"],
  [/^(after breakfast)$/, "ناشتے کے بعد"],
  [/^(before breakfast)$/, "ناشتے سے پہلے"],
  [/^(after dinner)$/, "رات کے کھانے کے بعد"],
  [/^(before dinner)$/, "رات کے کھانے سے پہلے"],
  [/^(with (a glass of )?water)$/, "پانی کے ساتھ"],
  [/^(with plenty of water|drink plenty of water)$/, "زیادہ پانی کے ساتھ"],
  [/^(with milk)$/, "دودھ کے ساتھ"],
  [/^(shake well|shake well before use)$/, "استعمال سے پہلے اچھی طرح ہلائیں"],
  [/^(apply (on|to) (the )?affected areas?)$/, "متاثرہ جگہ پر لگائیں"],
  [/^((complete|finish) the (full )?course)$/, "کورس مکمل کریں"],
  [/^((for|if) pain|when in pain)$/, "درد ہونے پر"],
  [/^((for|if) fever)$/, "بخار ہونے پر"],
];

export function urduDirections(d: Directions): UrduDirections {
  const unread: DirectionsPart[] = [];
  if (!clean(d.frequency)) return { text: null, unread };
  const schedule = readSchedule(d);
  if ("unread" in schedule) return { text: null, unread: [schedule.unread] };
  const parts = [schedule.text];

  for (const instruction of clean(d.instructions).split(/ ?[,;] ?|\. /).filter(Boolean)) {
    const said = instruction.split(" and ").map((i) => INSTRUCTIONS.find(([pattern]) => pattern.test(i.trim()))?.[1]);
    // All of it or none: "before breakfast and dinner" isn't just "before breakfast".
    if (!said.includes(undefined)) parts.push(said.join("، "));
    else if (!unread.includes("instructions")) unread.push("instructions");
  }

  const duration = clean(d.duration);
  const until = duration ? readDuration(duration) : null;
  if (until) parts.push(until);
  else if (duration) unread.push("duration");

  return { text: parts.join("، "), unread };
}

/**
 * The last day a prescription is meant to last, or null if its duration
 * doesn't say. `from` and the result are dates, "2026-12-16".
 */
export function prescriptionEnds(from: string, duration: string | null): string | null {
  const m = /^(?:for )?(\d{1,3}|one|two|three|four) ?(days?|d|weeks?|wks?|months?|years?)$/.exec(clean(duration));
  if (!m) return null;
  const n = NUMBER_WORDS[m[1]!] ?? Number(m[1]);
  const days = { d: 1, w: 7, m: 30, y: 365 }[m[2]![0] as "d" | "w" | "m" | "y"];
  return new Date(Date.parse(`${from}T00:00:00Z`) + n * days * 86_400_000).toISOString().slice(0, 10);
}
