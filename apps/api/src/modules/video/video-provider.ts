import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CALL_TOKEN_TTL_SECONDS,
  type CallRole,
} from '@careconnect/shared-types';

/** Who is joining a visit's call, and as what. */
export interface CallJoin {
  /** The visit's room: one per appointment. */
  room: string;
  /** Their user id (guest:<id> for a caregiver): unique in the room. */
  identity: string;
  /** Shown to the others. */
  name: string;
  role: CallRole;
  /** An audio visit: no camera. */
  audioOnly: boolean;
}

/** What the browser needs to join: the provider's client picks it up from here. */
export interface CallSession {
  provider: string;
  token: string;
  expiresAt: string;
  /** A real provider's server to connect to; null for the sandbox (our API). */
  url: string | null;
  /** STUN/TURN servers for a peer-to-peer connection (the sandbox's). */
  iceServers: { urls: string[] }[];
}

/**
 * A managed WebRTC provider: rooms and short-lived tokens to join them. The
 * API decides who may join (VideoService); the provider only checks the
 * token. A real one (LiveKit, Daily, ...) goes behind this interface.
 */
export interface VideoProvider {
  readonly name: string;
  readonly enabled: boolean;
  createSession(join: CallJoin): Promise<CallSession>;
}

export const VIDEO_PROVIDER = Symbol('VIDEO_PROVIDER');

/** The claims in a sandbox call token. */
export interface SandboxCallClaims {
  sub: string;
  room: string;
  name: string;
  role: CallRole;
  audioOnly: boolean;
  iat: number;
  exp: number;
  jti: string;
}

const b64url = (data: Buffer | string) =>
  Buffer.from(data).toString('base64url');
const HEADER = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
const sign = (input: string, secret: string) =>
  createHmac('sha256', secret).update(input).digest();

/** An HS256 JWT, as real providers' access tokens are. */
export function signCallToken(
  claims: Omit<SandboxCallClaims, 'iat' | 'exp' | 'jti'>,
  secret: string,
  now = Date.now(),
): { token: string; claims: SandboxCallClaims } {
  const iat = Math.floor(now / 1000);
  const full: SandboxCallClaims = {
    ...claims,
    iat,
    exp: iat + CALL_TOKEN_TTL_SECONDS,
    jti: randomBytes(8).toString('hex'),
  };
  const body = `${HEADER}.${b64url(JSON.stringify(full))}`;
  return { token: `${body}.${b64url(sign(body, secret))}`, claims: full };
}

/** The token's claims if it's ours, intact and not run out; else null. */
export function verifyCallToken(
  token: string,
  secret: string,
  now = Date.now(),
): SandboxCallClaims | null {
  const [header, payload, signature, extra] = token.split('.');
  if (!header || !payload || !signature || extra !== undefined) return null;
  if (header !== HEADER) return null;
  const expected = sign(`${header}.${payload}`, secret);
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null;
  }
  let claims: SandboxCallClaims;
  try {
    claims = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as SandboxCallClaims;
  } catch {
    return null;
  }
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) return null;
  if (typeof claims.room !== 'string' || typeof claims.sub !== 'string') {
    return null;
  }
  return claims;
}

/**
 * CareConnect's stand-in for the provider: the two browsers connect to each
 * other directly, and our API passes their setup messages along
 * (SandboxVideoController), checking this token each time. Media never
 * touches our servers. Fine for a demo; a real provider adds TURN relays
 * for networks that block direct connections, and sends each person's
 * media once rather than to every other browser.
 */
export class SandboxVideoProvider implements VideoProvider {
  readonly name = 'sandbox';
  readonly enabled = true;
  constructor(
    readonly secret: string,
    private readonly iceServers: { urls: string[] }[],
  ) {}
  createSession(join: CallJoin): Promise<CallSession> {
    const { token, claims } = signCallToken(
      {
        sub: join.identity,
        room: join.room,
        name: join.name,
        role: join.role,
        audioOnly: join.audioOnly,
      },
      this.secret,
    );
    return Promise.resolve({
      provider: this.name,
      token,
      expiresAt: new Date(claims.exp * 1000).toISOString(),
      url: null,
      iceServers: this.iceServers,
    });
  }
}

export class DisabledVideoProvider implements VideoProvider {
  readonly name = 'none';
  readonly enabled = false;
  createSession(): Promise<CallSession> {
    return Promise.reject(new Error('No video provider is set up'));
  }
}

export const DEV_SANDBOX_VIDEO_SECRET = 'careconnect-sandbox-video-secret';

/** VIDEO_PROVIDER, else the sandbox everywhere but production (as payments). */
export function chosenVideoProvider(config: ConfigService): string {
  return (
    config.get<string>('VIDEO_PROVIDER') ??
    (config.get<string>('NODE_ENV') === 'production' ? 'none' : 'sandbox')
  );
}

/**
 * SANDBOX_VIDEO_SECRET signs the sandbox's tokens. Unset, a fixed one for
 * local testing; in production a random one each start.
 */
function sandboxVideoSecret(config: ConfigService): string {
  const set = config.get<string>('SANDBOX_VIDEO_SECRET')?.trim();
  if (set) return set;
  return config.get<string>('NODE_ENV') === 'production'
    ? randomBytes(32).toString('hex')
    : DEV_SANDBOX_VIDEO_SECRET;
}

/**
 * SANDBOX_VIDEO_STUN: comma-separated stun: URLs, for calls between
 * different networks. Unset, none: two tabs or devices on one network
 * connect without one.
 */
function sandboxIceServers(config: ConfigService): { urls: string[] }[] {
  const urls = (config.get<string>('SANDBOX_VIDEO_STUN') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.startsWith('stun:'));
  return urls.length ? [{ urls }] : [];
}

export const videoProviderFactory: Provider = {
  provide: VIDEO_PROVIDER,
  inject: [ConfigService],
  useFactory: (config: ConfigService): VideoProvider =>
    chosenVideoProvider(config) === 'sandbox'
      ? new SandboxVideoProvider(
          sandboxVideoSecret(config),
          sandboxIceServers(config),
        )
      : new DisabledVideoProvider(),
};
