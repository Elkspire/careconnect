import { COMMON_DIAGNOSES, icd10Title, searchIcd10 } from './icd10';

const codes = (q: string) => searchIcd10(q).map((d) => d.code);

describe('ICD-10 search', () => {
  it('offers everyday diagnoses before anything is typed', () => {
    const offered = searchIcd10('');
    expect(offered).toHaveLength(Object.keys(COMMON_DIAGNOSES).length);
    expect(offered.every((d) => d.title)).toBe(true);
  });

  it('finds a code with or without its dot', () => {
    for (const q of ['E11.9', 'e119', 'E119']) {
      expect(codes(q)).toEqual(['E119']);
    }
    expect(codes('e11')[0]).toBe('E11');
    expect(codes('I10')).toEqual(['I10']);
  });

  it.each([
    ['hypertension', 'I10'],
    ['high blood pressure', 'I10'],
    ['bp', 'I10'],
    ['type 2 diabetes', 'E119'],
    ['sugar', 'E119'],
    ['typhoid', 'A010'],
    ['dengue', 'A90'],
    ['uti', 'N390'],
    ['low back pain', 'M545'],
    ['heart attack', 'I219'],
    ['hep c', 'B182'],
    ['tb', 'A150'],
    ['asthma', 'J459'],
    ['ckd', 'N189'],
    ['loose motions', 'A09'],
    ['covid', 'U071'],
    ['knee pain', 'M255'],
    // British spellings of an American list.
    ['iron deficiency anaemia', 'D509'],
    ['haemorrhoids', 'K649'],
  ])('%s: %s is among the first three', (query, code) => {
    expect(codes(query).slice(0, 3)).toContain(code);
  });

  it('finds nothing for nonsense, and at most 20 for anything', () => {
    expect(codes('zzzz')).toEqual([]);
    expect(codes('of the')).toEqual([]);
    expect(codes('disease')).toHaveLength(20);
  });

  it('knows which codes exist', () => {
    expect(icd10Title('I10')).toBe('Essential (primary) hypertension');
    expect(icd10Title('I99X')).toBeUndefined();
    expect(icd10Title('W19')).toBeUndefined();
  });
});
