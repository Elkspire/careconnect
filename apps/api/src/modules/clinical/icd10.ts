import type { DiagnosisCode } from '@careconnect/validation';
import { ICD10_CODES } from './icd10-codes';

/**
 * Everyday diagnoses: offered before anything is typed, put first in a
 * search, and found by the words doctors use for them.
 */
export const COMMON_DIAGNOSES: Record<string, string> = {
  I10: 'high blood pressure bp htn',
  E119: 'sugar diabetic dm2 t2dm niddm',
  J069: 'uri urti cold common cold chest infection',
  J029: 'sore throat',
  A09: 'loose motions stomach infection food poisoning diarrhoea ge',
  K219: 'gerd acidity acid reflux heartburn',
  K297: 'stomach inflammation',
  N390: 'uti urine infection',
  M545: 'backache lumbago',
  R51: 'head pain',
  G439: 'migraine headache',
  J459: 'asthmatic wheeze',
  D509: 'iron deficiency low hb',
  E039: 'underactive thyroid',
  E785: 'cholesterol high lipids dyslipidaemia',
  A010: 'enteric fever',
  A90: 'dengue virus',
  B54: 'malarial fever',
  J189: 'chest infection',
  J209: 'chest infection',
  M179: 'knee arthritis oa',
  L209: 'eczema',
  F411: 'gad anxiety',
  F329: 'depression mdd',
  R509: 'pyrexia',
};

/** Found by these words too, but not offered as common. */
const ALSO_KNOWN_AS: Record<string, string> = {
  E109: 't1dm dm1 insulin dependent',
  I219: 'heart attack mi',
  I209: 'angina chest pain',
  I251: 'ihd coronary heart disease cad',
  I259: 'ihd',
  I509: 'ccf chf heart failure',
  I639: 'stroke cva',
  G459: 'tia mini stroke',
  J449: 'copd emphysema',
  A150: 'tb pulmonary tb',
  A159: 'tb',
  B182: 'hep c hcv',
  B181: 'hep b hbv',
  B159: 'hep a jaundice',
  K649: 'piles',
  K589: 'ibs',
  K802: 'gallstones',
  N189: 'ckd kidney failure',
  N200: 'kidney stones renal stones',
  N40: 'bph enlarged prostate',
  E282: 'pcos pcod',
  E059: 'overactive thyroid',
  E559: 'low vitamin d',
  L409: 'plaque psoriasis',
  L700: 'pimples',
  M069: 'ra',
  M109: 'uric acid',
  B86: 'itch mite',
  H109: 'pink eye red eye',
  J111: 'flu',
  B019: 'chickenpox',
  R739: 'high sugar',
  R42: 'vertigo',
  R072: 'chest pain',
  R079: 'chest pain',
  M255: 'joint pain knee pain shoulder pain hip pain ankle pain',
  Z000: 'routine checkup check up physical',
  Z349: 'pregnant antenatal checkup',
  U071: 'covid corona coronavirus',
};

const IGNORED = new Set(['of', 'the', 'and', 'with', 'in', 'to', 'a', 'due']);

/** British and American spellings alike: "diarrhoea", "anaemia", "tumour". */
const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/oe|ae/g, 'e')
    .replace(/our\b/g, 'or')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !IGNORED.has(w));

interface Entry extends DiagnosisCode {
  words: string[];
  aliases: string[];
  common: boolean;
}

/** The list leaves out U codes; this one is needed. */
const EXTRA_CODES = 'U071 COVID-19';

const ENTRIES: Entry[] = `${ICD10_CODES}\n${EXTRA_CODES}`
  .split('\n')
  .map((line) => {
    const space = line.indexOf(' ');
    const code = line.slice(0, space);
    const title = line.slice(space + 1);
    return {
      code,
      title,
      words: wordsOf(title),
      aliases: wordsOf(COMMON_DIAGNOSES[code] ?? ALSO_KNOWN_AS[code] ?? ''),
      common: code in COMMON_DIAGNOSES,
    };
  });
const BY_CODE = new Map(ENTRIES.map((e) => [e.code, e]));
const found = ({ code, title }: Entry): DiagnosisCode => ({ code, title });

/** The code's title, or undefined if there's no such code. */
export const icd10Title = (code: string): string | undefined =>
  BY_CODE.get(code)?.title;

/**
 * Codes starting with what was typed ("E11.9", "e11"), or whose title or
 * everyday name has a word starting with each word typed. Likeliest first.
 */
export function searchIcd10(query: string, limit = 20): DiagnosisCode[] {
  const typed = query.trim();
  if (!typed) {
    return Object.keys(COMMON_DIAGNOSES).map((c) => found(BY_CODE.get(c)!));
  }
  if (/^[a-z]\d[0-9a-z]?\.?[0-9a-z]*$/i.test(typed)) {
    const code = typed.replace('.', '').toUpperCase();
    const byCode = ENTRIES.filter((e) => e.code.startsWith(code));
    if (byCode.length > 0) return byCode.slice(0, limit).map(found);
  }
  const wanted = wordsOf(typed);
  if (wanted.length === 0) return [];
  const starts = (words: string[], w: string) =>
    words.some((x) => x.startsWith(w));
  return (
    ENTRIES.flatMap((entry) => {
      if (
        !wanted.every((w) => starts(entry.words, w) || starts(entry.aliases, w))
      ) {
        return [];
      }
      const score =
        (entry.common ? 8 : entry.aliases.length > 0 ? 3 : 0) +
        // "hypothyroidism" before "Subclinical iodine-deficiency hypothyroidism".
        (entry.words.find((w) => w !== 'unspecified')?.startsWith(wanted[0]!)
          ? 4
          : 0) +
        (wanted.every((w) => entry.words.includes(w)) ? 2 : 0) +
        (wanted.every((w) => entry.aliases.includes(w)) ? 2 : 0) +
        (wanted.every((w) => starts(entry.aliases, w)) ? 4 : 0) -
        entry.words.length / 10;
      return [{ entry, score }];
    })
      // Equal ones stay in code order.
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ entry }) => found(entry))
  );
}
