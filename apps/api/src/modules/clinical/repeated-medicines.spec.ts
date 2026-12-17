import {
  ingredientsOf,
  repeatedMedicines,
  type CurrentMedicine,
} from '@careconnect/validation';

const on = (
  name: string,
  source: CurrentMedicine['source'] = 'record',
): CurrentMedicine => ({ name, source, since: null });

describe('ingredientsOf', () => {
  it.each([
    ['Panadol', ['paracetamol']],
    ['Tab. Panadol 500mg', ['paracetamol']],
    ['Acetaminophen', ['paracetamol']],
    ['Augmentin 625 mg', ['amoxicillin', 'clavulanic acid']],
    ['Co-amoxiclav', ['amoxicillin', 'clavulanic acid']],
    ['Tonoflex-P', ['tramadol', 'paracetamol']],
    ['Galvus Met 50/1000', ['vildagliptin', 'metformin']],
    ['Galvus 50', ['vildagliptin']],
    ['Amlodipine 5 mg, once daily', ['amlodipine']],
    ['Paracetamol + Orphenadrine', ['orphenadrine', 'paracetamol']],
    // Not known: its own name, without the strength and form.
    ['Surbex Z tablets', ['surbex z']],
    // Part of a word isn't a match.
    ['Aspirinol', ['aspirinol']],
  ])('%s', (name, ingredients) => {
    expect(ingredientsOf(name).sort()).toEqual([...ingredients].sort());
  });
});

describe('repeatedMedicines', () => {
  it('finds one medicine under two names', () => {
    expect(repeatedMedicines(['Calpol', 'Brufen'], [on('Panadol')])).toEqual([
      {
        index: 0,
        drugName: 'Calpol',
        match: 'same',
        ingredients: ['paracetamol'],
        other: { name: 'Panadol', source: 'record', since: null },
      },
    ]);
  });

  it('finds one ingredient inside a combination', () => {
    expect(repeatedMedicines(['Nuberol Forte'], [on('Panadol')])).toMatchObject(
      [{ match: 'same', ingredients: ['paracetamol'] }],
    );
  });

  it('finds a repeat on the same prescription, on the later line only', () => {
    expect(
      repeatedMedicines(['Losartan 50', 'Panadol', 'Cozaar'], []),
    ).toMatchObject([
      {
        index: 2,
        match: 'same',
        other: { name: 'Losartan 50', source: 'this' },
      },
    ]);
  });

  it('finds two of one kind, but says the same medicine first', () => {
    expect(repeatedMedicines(['Voltral'], [on('Brufen')])).toMatchObject([
      { match: 'kind', kind: 'nsaid', other: { name: 'Brufen' } },
    ]);
    expect(
      repeatedMedicines(
        ['Voltral'],
        [on('Brufen'), on('Diclofenac', 'summary')],
      ),
    ).toMatchObject([{ match: 'same', other: { source: 'summary' } }]);
  });

  it('matches a name it doesn’t know only to itself', () => {
    const current = [on('Surbex Z, once daily', 'summary')];
    expect(repeatedMedicines(['SURBEX Z'], current)).toHaveLength(1);
    expect(repeatedMedicines(['Surgam'], current)).toEqual([]);
  });

  it('leaves unrelated medicines and blank lines alone', () => {
    expect(
      repeatedMedicines(
        ['', 'Metformin', 'Aspirin 75', '500 mg'],
        [on('Amlodipine'), on('Brufen'), on('')],
      ),
    ).toEqual([]);
  });

  it('knows Caflam is diclofenac, and tells B vitamins apart', () => {
    expect(repeatedMedicines(['Caflam'], [on('Voltral')])).toMatchObject([
      { match: 'same', ingredients: ['diclofenac'] },
    ]);
    expect(repeatedMedicines(['Vitamin B12'], [on('Vitamin B6')])).toEqual([]);
  });
});
