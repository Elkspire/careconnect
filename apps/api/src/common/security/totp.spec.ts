import {
  generateTotpSecret,
  matchTotp,
  otpauthUrl,
  totpCodeAt,
  totpStep,
} from './totp';

// RFC 6238's test secret ("12345678901234567890") in base32.
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('TOTP', () => {
  it("matches the RFC's SHA-1 test vectors (last 6 digits)", () => {
    expect(totpCodeAt(RFC_SECRET, totpStep(59_000))).toBe('287082');
    expect(totpCodeAt(RFC_SECRET, totpStep(1_111_111_109_000))).toBe('081804');
    expect(totpCodeAt(RFC_SECRET, totpStep(2_000_000_000_000))).toBe('279037');
  });

  it('accepts the current code, and one step either side for a clock a little off', () => {
    const at = 1_700_000_000_000;
    const now = totpStep(at);
    expect(matchTotp(RFC_SECRET, totpCodeAt(RFC_SECRET, now), at)).toBe(now);
    expect(matchTotp(RFC_SECRET, totpCodeAt(RFC_SECRET, now - 1), at)).toBe(
      now - 1,
    );
    expect(matchTotp(RFC_SECRET, totpCodeAt(RFC_SECRET, now + 1), at)).toBe(
      now + 1,
    );
    expect(
      matchTotp(RFC_SECRET, totpCodeAt(RFC_SECRET, now - 2), at),
    ).toBeNull();
  });

  it('takes a code typed with a space, and refuses anything else', () => {
    const at = 1_700_000_000_000;
    const code = totpCodeAt(RFC_SECRET, totpStep(at));
    expect(
      matchTotp(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, at),
    ).not.toBeNull();
    expect(matchTotp(RFC_SECRET, '12345', at)).toBeNull();
    expect(matchTotp(RFC_SECRET, 'abcdef', at)).toBeNull();
  });

  it('makes a fresh 32-character base32 secret each time', () => {
    const a = generateTotpSecret();
    expect(a).toMatch(/^[A-Z2-7]{32}$/);
    expect(generateTotpSecret()).not.toBe(a);
  });

  it('puts the secret and labels in the link the QR code shows', () => {
    expect(otpauthUrl('ABC', '+923001234567')).toBe(
      'otpauth://totp/CareConnect%3A%2B923001234567?secret=ABC&issuer=CareConnect&algorithm=SHA1&digits=6&period=30',
    );
  });
});
