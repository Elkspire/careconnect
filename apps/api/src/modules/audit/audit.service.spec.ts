import { maskIp } from './audit.service';

describe('maskIp', () => {
  it('keeps the network part of an address, as on the plan', () => {
    expect(maskIp('39.40.12.7')).toBe('39.40.x.x');
    expect(maskIp('::ffff:182.185.3.4')).toBe('182.185.x.x');
    expect(maskIp('2400:adc5:1d2:3::1')).toBe('2400:adc5:…');
    expect(maskIp(null)).toBeNull();
  });
});
