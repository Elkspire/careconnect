import { ingredientsOf, KIND_OF, medicineWords } from "./drugs";

const ALLERGY_FAMILY = ["penicillin", "cephalosporin", "sulfonamide", "nsaid", "macrolide", "quinolone"] as const;
type AllergyFamily = (typeof ALLERGY_FAMILY)[number];

/** How people write each family, common misspellings included. */
const FAMILY_NAMES: Record<AllergyFamily, RegExp> = {
  penicillin: /\bpen+[ia]?c[iy]l+in(s|e)?\b|پینسلین|پنسلین/u,
  cephalosporin: /\bcephalosporins?\b/,
  sulfonamide: /\bsul(f|ph)a\b|\bsul(f|ph)onamides?\b/,
  nsaid: /\bnsaids?\b/,
  macrolide: /\bmacrolides?\b/,
  quinolone: /\b(fluoro)?quinolones?\b/,
};

const FAMILY_OF: Record<string, AllergyFamily> = {
  amoxicillin: "penicillin",
  ampicillin: "penicillin",
  cloxacillin: "penicillin",
  flucloxacillin: "penicillin",
  piperacillin: "penicillin",
  phenoxymethylpenicillin: "penicillin",
  benzylpenicillin: "penicillin",
  "benzathine benzylpenicillin": "penicillin",
  sulfamethoxazole: "sulfonamide",
  aspirin: "nsaid",
};

const familyOf = (ingredient: string): AllergyFamily | undefined => {
  const kind = KIND_OF.get(ingredient);
  return FAMILY_OF[ingredient] ?? ALLERGY_FAMILY.find((f) => f === kind);
};

function familiesOf(text: string): Set<AllergyFamily> {
  const plain = medicineWords(text);
  return new Set([
    ...ALLERGY_FAMILY.filter((f) => FAMILY_NAMES[f].test(plain)),
    ...ingredientsOf(text).flatMap((i) => familyOf(i) ?? []),
  ]);
}

export interface AllergyMatch {
  index: number;
  drugName: string;
  allergy: string;
  /** "related": penicillins and cephalosporins, where some people react to both. */
  match: "same" | "family" | "related";
}
const RANK = { same: 0, family: 1, related: 2 };

/** Each medicine's closest match to a recorded allergy. A prompt, not a full allergy checker. */
export function matchAllergies(drugNames: string[], allergies: string[]): AllergyMatch[] {
  const known = allergies
    .map((name) => ({
      name,
      plain: medicineWords(name),
      ingredients: ingredientsOf(name),
      families: familiesOf(name),
    }))
    .filter((a) => a.plain);
  return drugNames.flatMap((drugName, index) => {
    const plain = medicineWords(drugName);
    if (!plain) return [];
    const ingredients = ingredientsOf(drugName);
    const families = familiesOf(drugName);
    const found = known.flatMap((a): AllergyMatch[] => {
      const at = (match: AllergyMatch["match"]) => [{ index, drugName, allergy: a.name, match }];
      if (ingredients.some((i) => a.ingredients.includes(i)) || plain.includes(a.plain) || a.plain.includes(plain))
        return at("same");
      if ([...families].some((f) => a.families.has(f))) return at("family");
      if (
        (families.has("cephalosporin") && a.families.has("penicillin")) ||
        (families.has("penicillin") && a.families.has("cephalosporin"))
      )
        return at("related");
      return [];
    });
    return found.sort((a, b) => RANK[a.match] - RANK[b.match]).slice(0, 1);
  });
}
