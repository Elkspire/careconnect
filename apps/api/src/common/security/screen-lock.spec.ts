import { isGuessablePin, pinSchema } from '@careconnect/validation';
import { hashPin, pinMatches } from './screen-lock';

describe('lock-screen PIN', () => {
  it('turns down PINs anyone would try first', () => {
    for (const pin of ['0000', '7777', '1234', '3456', '9876', '6543']) {
      expect(isGuessablePin(pin)).toBe(true);
    }
    for (const pin of ['2580', '1357', '4096', '1235']) {
      expect(isGuessablePin(pin)).toBe(false);
    }
    expect(pinSchema.safeParse('12a4').success).toBe(false);
    expect(pinSchema.safeParse('12345').success).toBe(false);
    expect(pinSchema.safeParse('2580').success).toBe(true);
  });

  it('stores a salted hash that only the PIN matches', async () => {
    const stored = await hashPin('2580');
    expect(stored).toMatch(/^scrypt\$/);
    expect(stored).not.toContain('2580');
    // Salted: the same PIN hashes differently each time.
    expect(await hashPin('2580')).not.toBe(stored);
    expect(await pinMatches('2580', stored)).toBe(true);
    expect(await pinMatches('2581', stored)).toBe(false);
    expect(await pinMatches('2580', 'not-a-hash')).toBe(false);
  });
});
