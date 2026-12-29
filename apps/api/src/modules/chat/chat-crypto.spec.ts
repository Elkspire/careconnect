import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import {
  ChatCrypto,
  DEV_CHAT_ENCRYPTION_KEYS,
  chatCryptoFactory,
  parseChatKeys,
} from './chat-crypto';

const keyOf = (id: string) => `${id}:${randomBytes(32).toString('base64')}`;
const cryptoOf = (raw: string) => new ChatCrypto(parseChatKeys(raw) as never);
const factory = (env: Record<string, string>) =>
  (
    chatCryptoFactory as { useFactory: (c: ConfigService) => unknown }
  ).useFactory(new ConfigService(env));

describe('ChatCrypto', () => {
  const crypto = cryptoOf(keyOf('k1'));

  it('opens what it sealed, and never repeats a ciphertext', () => {
    const a = crypto.seal('Doctor sahiba, my sugar was 160', 'chat:t1');
    const b = crypto.seal('Doctor sahiba, my sugar was 160', 'chat:t1');
    expect(a).not.toEqual(b);
    expect(a).not.toContain('sugar');
    expect(a.startsWith('k1.')).toBe(true);
    expect(crypto.open(a, 'chat:t1')).toBe('Doctor sahiba, my sugar was 160');
  });

  it('refuses a message moved to another conversation', () => {
    const sealed = crypto.seal('hello', 'chat:t1');
    expect(() => crypto.open(sealed, 'chat:t2')).toThrow();
  });

  it('refuses anything changed', () => {
    const [id, iv, tag, data] = crypto
      .seal('hello there', 'chat:t1')
      .split('.');
    const flipped = Buffer.from(data!, 'base64url');
    flipped[0] = flipped[0]! ^ 1;
    expect(() =>
      crypto.open(
        [id, iv, tag, flipped.toString('base64url')].join('.'),
        'chat:t1',
      ),
    ).toThrow();
    expect(() => crypto.open('k1.abc', 'chat:t1')).toThrow('Damaged');
  });

  it('round-trips a file, keeping its bytes out of storage', () => {
    const file = randomBytes(5000);
    const { data, meta } = crypto.sealFile(file, 'chat:t1:file:a');
    expect(data.equals(file)).toBe(false);
    expect(crypto.openFile(data, meta, 'chat:t1:file:a').equals(file)).toBe(
      true,
    );
    expect(() => crypto.openFile(data, meta, 'chat:t1:file:b')).toThrow();
  });

  it('encrypts with the first key and still opens with an older one', () => {
    const old = keyOf('old');
    const sealedBefore = cryptoOf(old).seal('kept from last year', 'chat:t1');
    const rotated = cryptoOf(`${keyOf('new')},${old}`);
    expect(rotated.open(sealedBefore, 'chat:t1')).toBe('kept from last year');
    expect(rotated.seal('today', 'chat:t1').startsWith('new.')).toBe(true);
    expect(() => cryptoOf(keyOf('new')).open(sealedBefore, 'chat:t1')).toThrow(
      'Unknown chat key',
    );
  });
});

describe('CHAT_ENCRYPTION_KEYS', () => {
  it('says what is wrong with a bad setting', () => {
    expect(parseChatKeys('')).toBe('no keys');
    expect(parseChatKeys('nonsense')).toMatch(/<id>:<base64 key>/);
    expect(parseChatKeys('K1:abc')).toMatch(/lowercase/);
    expect(parseChatKeys('k1:abc')).toMatch(/32 bytes/);
    const one = keyOf('k1');
    expect(parseChatKeys(`${one},${one}`)).toMatch(/twice/);
    expect(parseChatKeys(`${one}, ${keyOf('k2')}`)).toHaveLength(2);
  });

  it('uses a fixed key locally, and none in production unless one is set', () => {
    expect(factory({})).toBeInstanceOf(ChatCrypto);
    expect(factory({ NODE_ENV: 'production' })).toBeNull();
    expect(
      factory({ NODE_ENV: 'production', CHAT_ENCRYPTION_KEYS: 'nonsense' }),
    ).toBeNull();
    expect(
      factory({
        NODE_ENV: 'production',
        CHAT_ENCRYPTION_KEYS: DEV_CHAT_ENCRYPTION_KEYS,
      }),
    ).toBeNull();
    expect(
      factory({
        NODE_ENV: 'production',
        CHAT_ENCRYPTION_KEYS: DEV_CHAT_ENCRYPTION_KEYS.replace('dev1', 'prod'),
      }),
    ).toBeNull();
    expect(
      factory({ NODE_ENV: 'production', CHAT_ENCRYPTION_KEYS: keyOf('p1') }),
    ).toBeInstanceOf(ChatCrypto);
  });
});
