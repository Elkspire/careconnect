import {
  prescriptionEnds,
  urduDirections,
  type Directions,
} from '@careconnect/validation';

const ur = (d: Directions) => urduDirections(d).text;

describe('urduDirections', () => {
  it('reads a whole line', () => {
    expect(
      urduDirections({
        drugName: 'Panadol',
        dosage: '1 tablet',
        frequency: '1+0+1',
        duration: '5 days',
        instructions: 'After meals',
      }),
    ).toEqual({
      text: 'صبح ایک گولی، رات کو ایک گولی، کھانے کے بعد، 5 دن تک',
      unread: [],
    });
  });

  it.each<[Directions, string]>([
    // How many, at each time of day.
    [{ dosage: '1 tab', frequency: '1×0×0' }, 'صبح ایک گولی'],
    [
      { dosage: '2 tablets', frequency: '1-0-1' },
      'صبح دو گولیاں، رات کو دو گولیاں',
    ],
    [{ dosage: 'tablet', frequency: '0+0+2' }, 'رات کو دو گولیاں'],
    [
      { dosage: '½ tablet', frequency: '1 + 0 + 1' },
      'صبح آدھی گولی، رات کو آدھی گولی',
    ],
    [
      { dosage: '1 capsule', frequency: '1+1+1+1' },
      'صبح ایک کیپسول، دوپہر کو ایک کیپسول، شام کو ایک کیپسول، رات کو ایک کیپسول',
    ],
    [
      { drugName: 'Tab. Norvasc', dosage: '5 mg', frequency: '1+0+0' },
      'صبح ایک گولی',
    ],
    [
      { dosage: '10 ml', frequency: '1+0+1' },
      'صبح 10 ملی لیٹر، رات کو 10 ملی لیٹر',
    ],
    [{ dosage: '250 mg/5 ml', frequency: '1+0+0' }, 'صبح ایک خوراک'],
    // IU is an amount, not a strength: it must never be dropped.
    [{ dosage: '10 IU', frequency: 'BD' }, 'دن میں دو بار 10 یونٹ'],
    [{ dosage: '10 IU', frequency: '1+0+1' }, 'صبح 10 یونٹ، رات کو 10 یونٹ'],
    [{ dosage: '1 tablet', frequency: 't.i.d.' }, 'دن میں تین بار ایک گولی'],
    // How often.
    [{ dosage: '1 tablet', frequency: 'OD' }, 'دن میں ایک بار ایک گولی'],
    [{ dosage: '5 ml', frequency: 'TDS' }, 'دن میں تین بار 5 ملی لیٹر'],
    [{ dosage: '2 puffs', frequency: 'twice daily' }, 'دن میں دو بار دو پف'],
    [{ dosage: '1 tablet', frequency: 'At night' }, 'رات کو ایک گولی'],
    [
      { dosage: '1 tablet', frequency: 'morning and night' },
      'صبح ایک گولی، رات کو ایک گولی',
    ],
    [
      { dosage: '1 tablet', frequency: 'every 8 hours' },
      'ہر 8 گھنٹے بعد ایک گولی',
    ],
    [{ dosage: '1 tablet', frequency: 'SOS' }, 'ضرورت پڑنے پر ایک گولی'],
    [
      { dosage: '1 tablet', frequency: 'TDS PRN' },
      'ضرورت پڑنے پر دن میں تین بار ایک گولی',
    ],
    [
      { dosage: '1 tablet', frequency: 'once weekly' },
      'ہفتے میں ایک بار ایک گولی',
    ],
    // A strength isn't an amount: it's left to the English.
    [
      { dosage: '10 mg', frequency: 'Once daily', duration: '90 days' },
      'دن میں ایک بار، 90 دن تک',
    ],
    [{ frequency: 'bd', duration: '1 week' }, 'دن میں دو بار، ایک ہفتے تک'],
    [
      { frequency: 'bd', instructions: 'before meals and with water' },
      'دن میں دو بار، کھانے سے پہلے، پانی کے ساتھ',
    ],
  ])('%j', (directions, text) => {
    expect(urduDirections(directions)).toEqual({ text, unread: [] });
  });

  it.each<[Directions, string]>([
    [{ dosage: '1-2 tablets', frequency: 'bd' }, 'dosage'],
    [{ dosage: 'half capsule', frequency: 'bd' }, 'dosage'],
    [{ dosage: 'as directed', frequency: 'bd' }, 'dosage'],
    [{ dosage: '1 tablet', frequency: '1x3' }, 'frequency'],
    [{ dosage: '1 tablet', frequency: '0+0+0' }, 'frequency'],
    [{ dosage: '1 tablet', frequency: 'once' }, 'frequency'],
    [{ dosage: '1 tablet', frequency: 'bd then od' }, 'frequency'],
    // Two tablets, or four?
    [{ dosage: '2 tablets', frequency: '2+0+2' }, 'frequency'],
  ])('says nothing for a dose it can’t read: %j', (directions, part) => {
    expect(urduDirections(directions)).toEqual({ text: null, unread: [part] });
  });

  it('says nothing until there’s a frequency', () => {
    expect(urduDirections({ dosage: '1 tablet', duration: '5 days' })).toEqual({
      text: null,
      unread: [],
    });
  });

  it('names what it left out', () => {
    expect(
      urduDirections({
        frequency: 'od',
        instructions: 'after meals, avoid grapefruit',
        duration: 'until review',
      }),
    ).toEqual({
      text: 'دن میں ایک بار، کھانے کے بعد',
      unread: ['instructions', 'duration'],
    });
    // Never half of an instruction, or the opposite of one.
    for (const instructions of [
      'before breakfast and tea',
      'do not take with food',
      'not after meals',
    ]) {
      expect(ur({ frequency: 'od', instructions })).toBe('دن میں ایک بار');
    }
  });
});

describe('prescriptionEnds', () => {
  it.each([
    ['5 days', '2026-12-21'],
    ['2 weeks', '2026-12-30'],
    ['1 month', '2027-01-15'],
    ['for 10 days', '2026-12-26'],
    ['continue', null],
    ['', null],
    [null, null],
  ])('%s', (duration, end) => {
    expect(prescriptionEnds('2026-12-16', duration)).toBe(end);
  });
});
