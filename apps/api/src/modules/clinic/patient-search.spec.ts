import { matchesPatientSearch } from './clinic.service';

const row = {
  fullName: 'Muhammad Imran Qureshi',
  guardianFullName: 'Muhammad Imran Qureshi',
  mrn: 'CC-10421',
  nationalId: '61101-1234567-3',
  phone: '923005512847',
  email: 'imran.q@gmail.com',
};

describe('matchesPatientSearch', () => {
  it('matches everyone when there is nothing to search for', () => {
    expect(matchesPatientSearch(row, undefined)).toBe(true);
    expect(matchesPatientSearch(row, '  ')).toBe(true);
  });

  it('matches part of a name or MRN, ignoring case', () => {
    expect(matchesPatientSearch(row, 'imran')).toBe(true);
    expect(matchesPatientSearch(row, 'cc-104')).toBe(true);
    expect(matchesPatientSearch(row, 'Nasreen')).toBe(false);
  });

  it('matches a phone number however it is typed', () => {
    for (const q of ['0300 5512847', '+92 300 5512847', '5512847']) {
      expect(matchesPatientSearch(row, q)).toBe(true);
    }
  });

  it('matches a CNIC with or without dashes', () => {
    expect(matchesPatientSearch(row, '61101-1234567-3')).toBe(true);
    expect(matchesPatientSearch(row, '6110112345673')).toBe(true);
  });

  it('matches part of an email, ignoring case', () => {
    expect(matchesPatientSearch(row, 'imran.q@')).toBe(true);
    expect(matchesPatientSearch(row, 'GMAIL.COM')).toBe(true);
    expect(matchesPatientSearch(row, 'nasreen@')).toBe(false);
  });

  it('ignores numbers too short to mean anything', () => {
    expect(matchesPatientSearch(row, '123')).toBe(false);
  });
});
