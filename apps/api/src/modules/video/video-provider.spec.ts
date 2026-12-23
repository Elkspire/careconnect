import { ConfigService } from '@nestjs/config';
import { CALL_TOKEN_TTL_SECONDS } from '@careconnect/shared-types';
import {
  DEV_SANDBOX_VIDEO_SECRET,
  DisabledVideoProvider,
  SandboxVideoProvider,
  signCallToken,
  verifyCallToken,
  videoProviderFactory,
} from './video-provider';

const claims = {
  sub: 'user-1',
  room: 'visit-1',
  name: 'Bilal Ahmed',
  role: 'patient' as const,
  audioOnly: false,
};

const make = (env: Record<string, string>) =>
  (
    videoProviderFactory as unknown as {
      useFactory: (c: ConfigService) => unknown;
    }
  ).useFactory(new ConfigService(env));

describe('call tokens', () => {
  const now = Date.parse('2026-12-24T10:00:00Z');

  it('signs a JWT that lasts ten minutes and reads back', () => {
    const { token, claims: signed } = signCallToken(claims, 's3cret', now);
    expect(token.split('.')).toHaveLength(3);
    expect(signed.exp - signed.iat).toBe(CALL_TOKEN_TTL_SECONDS);
    expect(verifyCallToken(token, 's3cret', now + 60_000)).toMatchObject(
      claims,
    );
  });

  it('refuses one run out, signed with another secret, or changed', () => {
    const { token } = signCallToken(claims, 's3cret', now);
    expect(
      verifyCallToken(token, 's3cret', now + CALL_TOKEN_TTL_SECONDS * 1000),
    ).toBeNull();
    expect(verifyCallToken(token, 'other', now)).toBeNull();
    const [h, , s] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...claims, room: 'visit-2', exp: 9e9 }),
    ).toString('base64url');
    expect(verifyCallToken(`${h}.${forged}.${s}`, 's3cret', now)).toBeNull();
    expect(verifyCallToken('not-a-token', 's3cret', now)).toBeNull();
    expect(verifyCallToken(`${token}.x`, 's3cret', now)).toBeNull();
  });

  it('is unguessable: two tokens for the same join differ', () => {
    const a = signCallToken(claims, 's3cret', now).token;
    const b = signCallToken(claims, 's3cret', now).token;
    expect(a).not.toBe(b);
  });
});

describe('choosing the provider', () => {
  it('is the sandbox with a test secret, but off in production', () => {
    const local = make({});
    expect(local).toBeInstanceOf(SandboxVideoProvider);
    expect((local as SandboxVideoProvider).secret).toBe(
      DEV_SANDBOX_VIDEO_SECRET,
    );
    expect(make({ NODE_ENV: 'production' })).toBeInstanceOf(
      DisabledVideoProvider,
    );
    expect(make({ VIDEO_PROVIDER: 'none' })).toBeInstanceOf(
      DisabledVideoProvider,
    );
  });

  it('takes the secret and STUN servers from the environment', async () => {
    const provider = make({
      NODE_ENV: 'production',
      VIDEO_PROVIDER: 'sandbox',
      SANDBOX_VIDEO_SECRET: 'from-env',
      SANDBOX_VIDEO_STUN: 'stun:stun.example.com:3478, https://not-stun',
    }) as SandboxVideoProvider;
    expect(provider.secret).toBe('from-env');
    const session = await provider.createSession({
      room: 'visit-1',
      identity: 'user-1',
      name: 'Bilal',
      role: 'patient',
      audioOnly: true,
    });
    expect(session).toMatchObject({
      provider: 'sandbox',
      url: null,
      iceServers: [{ urls: ['stun:stun.example.com:3478'] }],
    });
    expect(verifyCallToken(session.token, 'from-env')).toMatchObject({
      room: 'visit-1',
      audioOnly: true,
    });
  });
});
