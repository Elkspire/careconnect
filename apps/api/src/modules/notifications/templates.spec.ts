import { renderTemplate } from './templates';

describe('the day close summary', () => {
  const day = {
    clinicName: 'Khan Skin Clinic',
    closedByName: 'Nadia Hussain',
    day: '15 Dec 2026',
    collected: '12500',
    refunded: '0',
    expected: '7500',
    counted: '7000',
    difference: '-500',
    note: 'Change given twice',
  };

  it('says how the drawer came out, and the note', () => {
    const text = renderTemplate('day_closed', 'en', day);
    expect(text).toContain('Nadia Hussain closed 15 Dec 2026');
    expect(text).toContain('Collected: Rs 12,500');
    expect(text).toContain('Drawer: Rs 500 short');
    expect(text).not.toContain('Refunded');
    expect(
      renderTemplate('day_closed', 'en', { ...day, refunded: '1500' }),
    ).toContain('Refunded: Rs 1,500');
    expect(text).toContain('Note: Change given twice');
  });

  it('is balanced at no difference, and over above it', () => {
    const drawer = (difference: string) =>
      renderTemplate('day_closed', 'en', { ...day, difference, note: '' });
    expect(drawer('0')).toContain('Drawer: balanced');
    expect(drawer('200')).toContain('Drawer: Rs 200 over');
    expect(drawer('0')).not.toContain('Note');
  });
});

describe('the receipt message', () => {
  const receipt = {
    clinicName: 'Khan Skin Clinic',
    receipt: 'RCP-000012',
    patientName: 'Bilal',
    amount: '1500',
    method: 'cash',
    when: '15 Dec 2026, 16:20',
    ntn: '1234567-8',
  };

  it('has the amount, method and NTN, and no NTN line without one', () => {
    const text = renderTemplate('payment_receipt', 'en', receipt);
    expect(text).toContain('Paid: Rs 1,500 (Cash)');
    expect(text).toContain('NTN: 1234567-8');
    expect(
      renderTemplate('payment_receipt', 'en', { ...receipt, ntn: '' }),
    ).not.toContain('NTN');
  });
});
