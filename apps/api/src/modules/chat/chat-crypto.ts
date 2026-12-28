import { Logger, type Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Encryption for what people write in chat: message text and file names
 * (as text envelopes in the database) and file contents (as raw ciphertext
 * in storage). AES-256-GCM: a random 12-byte IV each time, and the thread
 * as associated data, so a message moved into another conversation fails
 * to open rather than showing there.
 *
 * CHAT_ENCRYPTION_KEYS is "<id>:<base64 32 bytes>", comma-separated. The
 * first key encrypts; every key listed can decrypt, so a new key goes first
 * and the old one stays until nothing uses it. Each envelope names its key.
 */

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_ID = /^[a-z0-9]{1,16}$/;

export interface ChatKey {
  id: string;
  key: Buffer;
}

/** For local testing only; production refuses to run chat on it. */
const DEV_KEY = Buffer.alloc(32, 7);
export const DEV_CHAT_ENCRYPTION_KEYS = `dev1:${DEV_KEY.toString('base64')}`;

/** The keys, or why they can't be used. */
export function parseChatKeys(raw: string): ChatKey[] | string {
  const keys: ChatKey[] = [];
  for (const part of raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const at = part.indexOf(':');
    if (at < 0) return 'each key must be "<id>:<base64 key>"';
    const id = part.slice(0, at);
    const key = Buffer.from(part.slice(at + 1), 'base64');
    if (!KEY_ID.test(id)) {
      return `key id "${id}" must be 1-16 lowercase letters or digits`;
    }
    if (key.length !== 32) return `key "${id}" must be 32 bytes, base64`;
    if (keys.some((k) => k.id === id)) return `key id "${id}" is listed twice`;
    keys.push({ id, key });
  }
  return keys.length ? keys : 'no keys';
}

const b64 = (b: Buffer) => b.toString('base64url');
const unb64 = (s: string) => Buffer.from(s, 'base64url');

export class ChatCrypto {
  constructor(private readonly keys: ChatKey[]) {}

  private get current(): ChatKey {
    return this.keys[0]!;
  }

  private keyFor(id: string): Buffer {
    const found = this.keys.find((k) => k.id === id);
    if (!found) throw new Error(`Unknown chat key "${id}"`);
    return found.key;
  }

  private encrypt(plain: Buffer, aad: string) {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.current.key, iv, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const data = Buffer.concat([cipher.update(plain), cipher.final()]);
    return { iv, tag: cipher.getAuthTag(), data };
  }

  private decrypt(
    keyId: string,
    iv: Buffer,
    tag: Buffer,
    data: Buffer,
    aad: string,
  ): Buffer {
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new Error('Damaged chat envelope');
    }
    const decipher = createDecipheriv(ALGORITHM, this.keyFor(keyId), iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    // Throws if the data, the tag or the associated data were changed.
    return Buffer.concat([decipher.update(data), decipher.final()]);
  }

  /** Text, as "<key id>.<iv>.<tag>.<ciphertext>". */
  seal(text: string, aad: string): string {
    const { iv, tag, data } = this.encrypt(Buffer.from(text, 'utf8'), aad);
    return [this.current.id, b64(iv), b64(tag), b64(data)].join('.');
  }

  open(envelope: string, aad: string): string {
    const [keyId, iv, tag, data, extra] = envelope.split('.');
    if (
      !keyId ||
      iv === undefined ||
      tag === undefined ||
      data === undefined ||
      extra !== undefined
    ) {
      throw new Error('Damaged chat envelope');
    }
    return this.decrypt(
      keyId,
      unb64(iv),
      unb64(tag),
      unb64(data),
      aad,
    ).toString('utf8');
  }

  /** A file: its ciphertext, and "<key id>.<iv>.<tag>" to keep beside it. */
  sealFile(plain: Buffer, aad: string): { data: Buffer; meta: string } {
    const { iv, tag, data } = this.encrypt(plain, aad);
    return { data, meta: [this.current.id, b64(iv), b64(tag)].join('.') };
  }

  openFile(data: Buffer, meta: string, aad: string): Buffer {
    const [keyId, iv, tag, extra] = meta.split('.');
    if (
      !keyId ||
      iv === undefined ||
      tag === undefined ||
      extra !== undefined
    ) {
      throw new Error('Damaged chat envelope');
    }
    return this.decrypt(keyId, unb64(iv), unb64(tag), data, aad);
  }
}

export const CHAT_CRYPTO = Symbol('CHAT_CRYPTO');

/**
 * The keys from CHAT_ENCRYPTION_KEYS. Unset, a fixed key for local testing;
 * in production, none, and chat says it isn't set up rather than storing
 * anything under a key everyone can read. A malformed setting is logged and
 * treated the same, so it can't take the rest of the API down.
 */
export const chatCryptoFactory: Provider = {
  provide: CHAT_CRYPTO,
  inject: [ConfigService],
  useFactory: (config: ConfigService): ChatCrypto | null => {
    const set = config.get<string>('CHAT_ENCRYPTION_KEYS')?.trim();
    const production = config.get<string>('NODE_ENV') === 'production';
    if (!set && production) {
      new Logger('ChatCrypto').warn(
        'CHAT_ENCRYPTION_KEYS is not set: secure chat is off',
      );
      return null;
    }
    const keys = parseChatKeys(set || DEV_CHAT_ENCRYPTION_KEYS);
    if (typeof keys === 'string') {
      new Logger('ChatCrypto').error(
        `CHAT_ENCRYPTION_KEYS is unusable (${keys}): secure chat is off`,
      );
      return null;
    }
    if (production && keys.some((k) => k.key.equals(DEV_KEY))) {
      new Logger('ChatCrypto').error(
        'CHAT_ENCRYPTION_KEYS uses the local test key: secure chat is off',
      );
      return null;
    }
    return new ChatCrypto(keys);
  },
};
