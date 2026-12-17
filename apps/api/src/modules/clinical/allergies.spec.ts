import { matchAllergies } from '@careconnect/validation';

describe('matchAllergies', () => {
  it.each([
    ['Amoxicillin-clavulanate 625 mg', 'Penicillin', 'family'],
    ['Augmentin 625mg', 'Penicillin (rash)', 'family'],
    ['Co-amoxiclav', 'Pencillin', 'family'],
    ['Amoxil', 'پینسلین', 'family'],
    ['Tazocin 4.5g', 'penicillins', 'family'],
    ['Penicillin V', 'Penicillin', 'same'],
    ['Augmentin', 'Amoxil', 'same'],
    ['Velosef', 'Penicillin', 'related'],
    ['Amoxil', 'Keflex', 'related'],
    ['Septran', 'Sulfa drugs', 'family'],
    ['Brufen', 'Aspirin', 'family'],
    // Not known here: still matched by name.
    ['Surbex Z', 'surbex z', 'same'],
    ['Panadol', 'Penicillin', undefined],
    ['Azomax', 'Penicillin', undefined],
    ['Amoxil', 'None known', undefined],
    ['', 'Penicillin', undefined],
  ])('%s with %s', (drug, allergy, match) => {
    expect(matchAllergies([drug], [allergy])[0]?.match).toBe(match);
  });

  it('gives each line its closest match', () => {
    expect(
      matchAllergies(['Panadol', 'Amoxil'], ['Keflex', 'Penicillin']),
    ).toEqual([
      { index: 1, drugName: 'Amoxil', allergy: 'Penicillin', match: 'family' },
    ]);
  });
});
