import { maskPhone } from './mask';

describe('maskPhone', () => {
  it('keeps the country and network code and the last 3 digits', () => {
    expect(maskPhone('923001234567')).toBe('92300••••567');
    expect(maskPhone('+923001234567')).toBe('+92300••••567');
  });

  it('hides all but the last 2 digits of a short number', () => {
    expect(maskPhone('12345')).toBe('•••45');
  });

  it('leaves a missing number missing', () => {
    expect(maskPhone(null)).toBeNull();
  });
});
