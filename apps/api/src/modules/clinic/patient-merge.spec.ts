import {
  findDuplicatePairs,
  namesAlike,
  type PracticeSubject,
} from './patient-merge.service';

const person = (over: Partial<PracticeSubject>): PracticeSubject => ({
  patientId: 'p1',
  familyMemberId: null,
  fullName: 'Muhammad Imran Qureshi',
  mrn: 'CC-10001',
  nationalId: null,
  dob: null,
  phone: null,
  email: null,
  ...over,
});

describe('namesAlike', () => {
  it('matches initials and the same words', () => {
    expect(namesAlike('M. Imran Qureshi', 'Muhammad Imran Qureshi')).toBe(true);
    expect(namesAlike('Imran Qureshi', 'Muhammad Imran Qureshi')).toBe(true);
  });
  it('tells different names apart', () => {
    expect(namesAlike('Hassan Ali', 'Hussain Ali')).toBe(false);
    expect(namesAlike('', 'Hussain Ali')).toBe(false);
  });
});

describe('findDuplicatePairs', () => {
  it('pairs two records with the same CNIC, across accounts', () => {
    const pairs = findDuplicatePairs([
      person({ patientId: 'p1', nationalId: '61101-1234567-3' }),
      person({
        patientId: 'p2',
        mrn: 'CC-10002',
        fullName: 'M. Imran Qureshi',
        nationalId: '61101-1234567-3',
      }),
      person({
        patientId: 'p3',
        mrn: 'CC-10003',
        nationalId: '35202-0000000-1',
      }),
    ]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]!.reasons).toEqual(['nationalId']);
    expect([pairs[0]!.a.patientId, pairs[0]!.b.patientId].sort()).toEqual([
      'p1',
      'p2',
    ]);
  });

  it('pairs someone who added themself as a family member (same mobile and birthday)', () => {
    const pairs = findDuplicatePairs([
      person({ phone: '923001234567', dob: '1968-03-14' }),
      person({
        familyMemberId: 'f1',
        mrn: 'CC-10009',
        fullName: 'Imran Qureshi',
        phone: '923001234567',
        dob: '1968-03-14',
      }),
    ]);
    expect(pairs.map((p) => p.reasons)).toEqual([['phoneDob']]);
  });

  it("doesn't take twins for one child, but does catch the same child added twice", () => {
    const twins = findDuplicatePairs([
      person({
        familyMemberId: 'f1',
        fullName: 'Hassan Ali',
        phone: '923001234567',
        dob: '2019-05-01',
      }),
      person({
        familyMemberId: 'f2',
        fullName: 'Hussain Ali',
        phone: '923001234567',
        dob: '2019-05-01',
      }),
    ]);
    expect(twins).toEqual([]);
    const twice = findDuplicatePairs([
      person({
        familyMemberId: 'f1',
        fullName: 'Zainab Bibi',
        phone: '923001234567',
        dob: '2019-05-01',
      }),
      person({
        familyMemberId: 'f2',
        fullName: 'Zainab',
        phone: '923001234567',
        dob: '2019-05-01',
      }),
    ]);
    expect(twice).toHaveLength(1);
  });

  it('gives both reasons when both match, once', () => {
    const pairs = findDuplicatePairs([
      person({
        nationalId: '61101-1234567-3',
        phone: '923001234567',
        dob: '1968-03-14',
      }),
      person({
        familyMemberId: 'f1',
        nationalId: '61101-1234567-3',
        phone: '923001234567',
        dob: '1968-03-14',
      }),
    ]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]!.reasons.sort()).toEqual(['nationalId', 'phoneDob']);
  });

  it('needs a date of birth for the mobile rule', () => {
    expect(
      findDuplicatePairs([
        person({ phone: '923001234567' }),
        person({ familyMemberId: 'f1', phone: '923001234567' }),
      ]),
    ).toEqual([]);
  });
});
