/**
 * Spots the same medicine twice. "Panadol" and "Calpol" are both
 * paracetamol, so comparing names isn't enough: this knows the ingredients
 * of common generics and brands sold in Pakistan. A name it doesn't know
 * only matches itself.
 *
 * It's a prompt to look again, not an interaction checker, and the list
 * isn't complete. The prescriber decides.
 */

/** Medicines of one kind that are rarely meant to be taken together. */
export const DRUG_CLASS = [
  "nsaid",
  "ppi",
  "h2_blocker",
  "statin",
  "ace_arb",
  "beta_blocker",
  "calcium_blocker",
  "thiazide",
  "sulfonylurea",
  "dpp4",
  "sglt2",
  "ssri",
  "benzodiazepine",
  "antihistamine",
  "quinolone",
  "macrolide",
  "cephalosporin",
  "anticoagulant",
  "gabapentinoid",
] as const;
export type DrugClass = (typeof DRUG_CLASS)[number];

/** Ingredient, its kind if that matters, and its other names (spellings and brands). */
const INGREDIENTS: Array<[name: string, kind: DrugClass | null, aliases?: string]> = [
  // Pain and fever. Aspirin is mostly given in a low dose for the heart, so it isn't counted as an NSAID.
  ["paracetamol", null, "acetaminophen, panadol, calpol, disprol, febrol, provas"],
  ["aspirin", null, "acetylsalicylic acid, ascard, loprin, disprin"],
  ["ibuprofen", "nsaid", "brufen"],
  ["diclofenac", "nsaid", "voltral, voltaren, dicloran, caflam"],
  ["naproxen", "nsaid", "synflex"],
  ["mefenamic acid", "nsaid", "ponstan"],
  ["celecoxib", "nsaid", "celebrex, celbexx"],
  ["etoricoxib", "nsaid", "arcoxia"],
  ["meloxicam", "nsaid", "mobic"],
  ["piroxicam", "nsaid", "feldene"],
  ["aceclofenac", "nsaid"],
  ["ketorolac", "nsaid", "toradol"],
  ["ketoprofen", "nsaid"],
  ["flurbiprofen", "nsaid", "froben"],
  ["indomethacin", "nsaid", "indometacin"],
  ["lornoxicam", "nsaid"],
  ["tramadol", null, "tramal"],
  ["orphenadrine", null],
  ["pregabalin", "gabapentinoid", "lyrica, gabica"],
  ["gabapentin", "gabapentinoid", "neurontin"],
  // Stomach
  ["omeprazole", "ppi", "risek, losec"],
  ["esomeprazole", "ppi", "nexum, nexium"],
  ["pantoprazole", "ppi"],
  ["lansoprazole", "ppi"],
  ["rabeprazole", "ppi"],
  ["dexlansoprazole", "ppi"],
  ["famotidine", "h2_blocker", "pepcidine, pepcid"],
  ["ranitidine", "h2_blocker", "zantac"],
  ["cimetidine", "h2_blocker"],
  ["domperidone", null, "motilium"],
  ["metoclopramide", null, "maxolon, metoclon"],
  ["ondansetron", null, "zofran, onset"],
  ["dimenhydrinate", null, "gravinate"],
  ["loperamide", null, "imodium"],
  ["hyoscine", null, "buscopan, hyoscine butylbromide"],
  // Infection
  ["amoxicillin", null, "amoxycillin, amoxil"],
  ["clavulanic acid", null, "clavulanate"],
  ["ampicillin", null],
  ["cloxacillin", null],
  ["flucloxacillin", null],
  ["piperacillin", null, "tazocin, tanzo"],
  ["phenoxymethylpenicillin", null, "penicillin v"],
  ["benzylpenicillin", null, "penicillin g"],
  ["benzathine benzylpenicillin", null, "benzathine penicillin, penidure"],
  ["cefradine", "cephalosporin", "cephradine, velosef"],
  ["cefalexin", "cephalosporin", "cephalexin, keflex, ceporex"],
  ["cefixime", "cephalosporin", "cefspan"],
  ["cefuroxime", "cephalosporin", "zinnat, zinacef"],
  ["cefaclor", "cephalosporin", "ceclor"],
  ["cefpodoxime", "cephalosporin"],
  ["ceftriaxone", "cephalosporin", "rocephin"],
  ["azithromycin", "macrolide", "azomax, zithromax"],
  ["clarithromycin", "macrolide", "klaricid"],
  ["erythromycin", "macrolide", "erythrocin"],
  ["ciprofloxacin", "quinolone", "ciproxin, novidat"],
  ["levofloxacin", "quinolone", "leflox, tavanic"],
  ["moxifloxacin", "quinolone", "avelox, moxiget"],
  ["ofloxacin", "quinolone"],
  ["metronidazole", null, "flagyl"],
  ["doxycycline", null, "vibramycin"],
  ["linezolid", null],
  ["nitrofurantoin", null],
  ["fluconazole", null, "diflucan"],
  ["aciclovir", null, "acyclovir, zovirax"],
  ["ivermectin", null],
  ["albendazole", null, "zentel"],
  ["sulfamethoxazole", null],
  ["trimethoprim", null],
  // Heart and blood pressure
  ["amlodipine", "calcium_blocker", "norvasc, sofvasc"],
  ["nifedipine", "calcium_blocker", "adalat"],
  ["losartan", "ace_arb", "cozaar, eziday"],
  ["valsartan", "ace_arb", "diovan"],
  ["telmisartan", "ace_arb", "micardis"],
  ["candesartan", "ace_arb"],
  ["irbesartan", "ace_arb"],
  ["olmesartan", "ace_arb"],
  ["lisinopril", "ace_arb", "zestril"],
  ["ramipril", "ace_arb", "tritace"],
  ["enalapril", "ace_arb", "renitec"],
  ["captopril", "ace_arb", "capoten"],
  ["perindopril", "ace_arb", "coversyl"],
  ["atenolol", "beta_blocker", "tenormin"],
  ["bisoprolol", "beta_blocker", "concor"],
  ["metoprolol", "beta_blocker"],
  ["carvedilol", "beta_blocker"],
  ["nebivolol", "beta_blocker"],
  ["propranolol", "beta_blocker", "inderal"],
  ["hydrochlorothiazide", "thiazide", "hctz"],
  ["indapamide", "thiazide", "natrilix"],
  ["furosemide", null, "frusemide, lasix"],
  ["spironolactone", null, "aldactone"],
  ["atorvastatin", "statin", "lipitor, lipiget"],
  ["rosuvastatin", "statin", "crestor, rovista"],
  ["simvastatin", "statin", "zocor"],
  ["clopidogrel", null, "plavix, lowplat"],
  ["warfarin", "anticoagulant"],
  ["rivaroxaban", "anticoagulant", "xarelto"],
  ["apixaban", "anticoagulant", "eliquis"],
  ["enoxaparin", "anticoagulant", "clexane"],
  // Diabetes and thyroid
  ["metformin", null, "glucophage, neodipar"],
  ["glimepiride", "sulfonylurea", "amaryl, getryl"],
  ["gliclazide", "sulfonylurea", "diamicron"],
  ["glibenclamide", "sulfonylurea", "glyburide, daonil"],
  ["sitagliptin", "dpp4", "januvia"],
  ["vildagliptin", "dpp4", "galvus"],
  ["linagliptin", "dpp4", "trajenta"],
  ["empagliflozin", "sglt2", "jardiance"],
  ["dapagliflozin", "sglt2", "forxiga"],
  ["levothyroxine", null, "thyroxine, eltroxin"],
  ["carbimazole", null],
  // Chest and allergy
  ["salbutamol", null, "albuterol, ventolin"],
  ["salmeterol", null],
  ["fluticasone", null],
  ["montelukast", null, "singulair, montiget"],
  ["cetirizine", "antihistamine", "zyrtec, rigix"],
  ["levocetirizine", "antihistamine", "xyzal"],
  ["loratadine", "antihistamine", "claritin, softin"],
  ["desloratadine", "antihistamine"],
  ["fexofenadine", "antihistamine", "telfast, fexet"],
  ["chlorpheniramine", "antihistamine", "chlorphenamine, piriton"],
  ["prednisolone", null, "deltacortril"],
  ["dexamethasone", null, "decadron"],
  // Mind and nerves
  ["escitalopram", "ssri", "cipralex"],
  ["citalopram", "ssri"],
  ["sertraline", "ssri", "zoloft"],
  ["fluoxetine", "ssri", "prozac"],
  ["paroxetine", "ssri"],
  ["alprazolam", "benzodiazepine", "xanax"],
  ["bromazepam", "benzodiazepine", "lexotanil"],
  ["clonazepam", "benzodiazepine", "rivotril"],
  ["diazepam", "benzodiazepine", "valium"],
  ["lorazepam", "benzodiazepine", "ativan"],
  ["carbamazepine", null, "tegral, tegretol"],
  ["valproate", null, "valproic acid, sodium valproate, divalproex, epival"],
  ["levetiracetam", null, "keppra"],
  ["nimesulide", "nsaid", "nims"],
  ["vitamin b1", null, "thiamine"],
  ["vitamin b6", null, "pyridoxine"],
  ["vitamin b12", null, "cyanocobalamin, mecobalamin, methylcobalamin"],
];

/** Brands and short names with more than one ingredient. */
const COMBINATIONS: Record<string, string[]> = {
  augmentin: ["amoxicillin", "clavulanic acid"],
  calamox: ["amoxicillin", "clavulanic acid"],
  "co amoxiclav": ["amoxicillin", "clavulanic acid"],
  septran: ["sulfamethoxazole", "trimethoprim"],
  "co trimoxazole": ["sulfamethoxazole", "trimethoprim"],
  cotrimoxazole: ["sulfamethoxazole", "trimethoprim"],
  "tonoflex p": ["tramadol", "paracetamol"],
  nuberol: ["paracetamol", "orphenadrine"],
  "nuberol forte": ["paracetamol", "orphenadrine"],
  janumet: ["sitagliptin", "metformin"],
  treviamet: ["sitagliptin", "metformin"],
  "galvus met": ["vildagliptin", "metformin"],
  exforge: ["amlodipine", "valsartan"],
  "co diovan": ["valsartan", "hydrochlorothiazide"],
  seretide: ["salmeterol", "fluticasone"],
  arinac: ["ibuprofen", "pseudoephedrine"],
};

/** Lowercase words with single spaces: "Tonoflex-P 500mg" is "tonoflex p 500 mg". */
export const medicineWords = (name: string) =>
  name
    .toLowerCase()
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export const KIND_OF = new Map(INGREDIENTS.map(([name, kind]) => [name, kind]));
/** Every known name and its ingredients, longest first so "galvus met" is found before "galvus". */
const KNOWN: Array<[string, string[]]> = [
  ...INGREDIENTS.flatMap(([name, , aliases]) =>
    [name, ...(aliases?.split(", ") ?? [])].map((n): [string, string[]] => [medicineWords(n), [name]]),
  ),
  ...Object.entries(COMBINATIONS),
].sort(([a], [b]) => b.length - a.length);

/** Forms, units and the like: not part of a medicine's name. */
const NOT_A_NAME =
  /^(\d+|mg|mcg|g|gm|ml|iu|units?|tabs?|tablets?|caps?|capsules?|syp|syrup|susp|suspension|inj|injection|drops?|cream|ointment|gel|inhaler|sachets?|sr|xr|mr|cr|er)$/;

/** What's in a medicine, or its own name if it isn't a known one. */
export function ingredientsOf(drugName: string): string[] {
  let left = ` ${medicineWords(drugName)} `;
  const found = new Set<string>();
  for (const [name, ingredients] of KNOWN) {
    if (!left.includes(` ${name} `)) continue;
    left = left.replace(` ${name} `, " ");
    for (const i of ingredients) found.add(i);
  }
  if (found.size > 0) return [...found];
  const name = left
    .split(" ")
    .filter((w) => w && !NOT_A_NAME.test(w))
    .join(" ");
  return name ? [name] : [];
}

/** The same ingredient, or the same start to two names not known here ("Surbex Z", "Surbex Z daily"). */
const sameIngredient = (a: string, b: string) =>
  a === b || (!KIND_OF.has(a) && !KIND_OF.has(b) && (`${a} `.startsWith(`${b} `) || `${b} `.startsWith(`${a} `)));

/** Where a medicine the patient is already on was found. */
export const MEDICINE_SOURCE = ["record", "prescription", "summary"] as const;
export type MedicineSource = (typeof MEDICINE_SOURCE)[number];

export interface CurrentMedicine {
  name: string;
  /** Their medications list, another visit's prescription, or their medical summary. */
  source: MedicineSource;
  /** When it was started or prescribed; the summary doesn't say. */
  since: string | null;
}

export type RepeatedMedicine = {
  /** Which line of the prescription. */
  index: number;
  drugName: string;
  /** The other one: on the same prescription, or already being taken. */
  other: { name: string; source: MedicineSource | "this"; since: string | null };
} & (
  | { match: "same"; ingredients: string[] }
  /** Different medicines of one kind, e.g. two NSAIDs. */
  | { match: "kind"; kind: DrugClass }
);

/**
 * Lines of a prescription that repeat an earlier line or a medicine the
 * patient is already on. Each line gets its closest match: the same
 * ingredient before the same kind, this prescription before the others.
 */
export function repeatedMedicines(drugNames: string[], current: CurrentMedicine[]): RepeatedMedicine[] {
  const lines = drugNames.map((name) => ({ name, ingredients: ingredientsOf(name) }));
  const taking = current.map((c) => ({ ...c, ingredients: ingredientsOf(c.name) }));
  const kinds = (ingredients: string[]) => ingredients.map((i) => KIND_OF.get(i)).filter((k) => !!k);
  return lines.flatMap(({ name, ingredients }, index): RepeatedMedicine[] => {
    const others = [
      ...lines.slice(0, index).map((l) => ({ ...l, source: "this" as const, since: null })),
      ...taking,
    ];
    const found = (o: (typeof others)[number]) => ({
      index,
      drugName: name,
      other: { name: o.name, source: o.source, since: o.since },
    });
    for (const o of others) {
      const shared = ingredients.filter((i) => o.ingredients.some((other) => sameIngredient(i, other)));
      if (shared.length > 0) return [{ ...found(o), match: "same", ingredients: shared }];
    }
    for (const o of others) {
      const kind = kinds(ingredients).find((k) => kinds(o.ingredients).includes(k));
      if (kind) return [{ ...found(o), match: "kind", kind }];
    }
    return [];
  });
}
