import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { WebhookOutcome } from '../../common/database/schema';
import { WALLET_GATEWAY, type WalletGateway } from './wallet-gateway';

/**
 * A payment gateway's webhook, read and checked. Each provider signs and
 * shapes its own; a WebhookVerifier turns it into this.
 */
export interface GatewayEvent {
  /** The provider's id for this notification: the same one again is a retry. */
  eventId: string;
  /** Ours (JC-/EP-/OP-), when the provider echoes it. */
  reference: string | null;
  /** The provider's own transaction ID. */
  transactionId: string | null;
  outcome: WebhookOutcome;
  /** Whole rupees, when the provider says. */
  amount: number | null;
  /** Why it was declined or failed. */
  reason: string | null;
  cardLast4: string | null;
  /** The body as sent, for the record. */
  payload: unknown;
}

/** Not signed by the provider, or not recently: refused with nothing kept. */
export class WebhookSignatureError extends Error {}
/** Signed, but not something we understand. */
export class WebhookPayloadError extends Error {}

export interface WebhookVerifier {
  /** The provider's name in the URL, and the gateway name on its payments. */
  readonly provider: string;
  /**
   * Throws WebhookSignatureError unless the provider signed exactly these
   * bytes, WebhookPayloadError if it did but they don't parse.
   */
  verify(raw: Buffer, headers: IncomingHttpHeaders): GatewayEvent;
}

export const WEBHOOK_VERIFIERS = Symbol('WEBHOOK_VERIFIERS');

// ---- CareConnect's own signature scheme (the sandbox's) ----
//
//   CareConnect-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>
//
// over "<t>.<raw body>" with a shared secret. More than one v1 is allowed,
// and more than one secret, so a secret can be changed without dropping
// webhooks. Older or newer than five minutes is refused: a captured
// webhook can't be replayed later. Real providers' adapters check their
// own scheme (JazzCash's pp_SecureHash, a card provider's header) instead.

export const SIGNATURE_HEADER = 'careconnect-signature';
export const SIGNATURE_TOLERANCE_S = 5 * 60;

export function signPayload(
  secret: string,
  raw: Buffer | string,
  at = Math.floor(Date.now() / 1000),
): string {
  const mac = createHmac('sha256', secret)
    .update(`${at}.`)
    .update(raw)
    .digest('hex');
  return `t=${at},v1=${mac}`;
}

export function checkSignature(
  secrets: readonly string[],
  raw: Buffer,
  header: string | string[] | undefined,
  now = Date.now(),
): void {
  if (typeof header !== 'string' || !header) {
    throw new WebhookSignatureError('No signature');
  }
  const parts = header.split(',').map((part) => {
    const at = part.indexOf('=');
    return [part.slice(0, at).trim(), part.slice(at + 1).trim()] as const;
  });
  const t = parts.find(([key]) => key === 't')?.[1];
  const given = parts
    .filter(([key, value]) => key === 'v1' && /^[0-9a-f]{64}$/.test(value))
    .map(([, value]) => Buffer.from(value, 'hex'));
  if (!t || !/^\d{1,12}$/.test(t) || given.length === 0) {
    throw new WebhookSignatureError('Malformed signature');
  }
  if (Math.abs(now / 1000 - Number(t)) > SIGNATURE_TOLERANCE_S) {
    throw new WebhookSignatureError('Signature is too old or too new');
  }
  for (const secret of secrets) {
    const expected = createHmac('sha256', secret)
      .update(`${t}.`)
      .update(raw)
      .digest();
    if (given.some((mac) => timingSafeEqual(mac, expected))) return;
  }
  throw new WebhookSignatureError('Signature does not match');
}

// ---- the sandbox gateway's webhooks ----

const SANDBOX_TYPES = {
  'payment.approved': 'approved',
  'payment.declined': 'declined',
  'payment.failed': 'failed',
  'refund.succeeded': 'refunded',
} as const satisfies Record<string, WebhookOutcome>;

const optional = <T extends z.ZodTypeAny>(schema: T) =>
  schema
    .nullable()
    .optional()
    .transform((value) => value ?? null);

export const sandboxEventSchema = z
  .object({
    id: z.string().min(1).max(200),
    type: z.enum(Object.keys(SANDBOX_TYPES) as [keyof typeof SANDBOX_TYPES]),
    reference: optional(z.string().min(1).max(100)),
    transactionId: optional(z.string().min(1).max(100)),
    amount: optional(z.number().int().positive()),
    reason: optional(z.string().max(300)),
    cardLast4: optional(z.string().regex(/^\d{4}$/)),
  })
  .refine((e) => e.reference !== null || e.transactionId !== null, {
    message: 'A reference or a transaction ID is needed',
  });
export type SandboxEvent = z.input<typeof sandboxEventSchema>;

/**
 * The sandbox gateway's webhooks, signed with CareConnect's scheme. The
 * sandbox's test pages send theirs through the same check as anyone else.
 */
export class SandboxWebhookVerifier implements WebhookVerifier {
  readonly provider = 'sandbox';
  constructor(private readonly secrets: readonly string[]) {}

  verify(raw: Buffer, headers: IncomingHttpHeaders): GatewayEvent {
    checkSignature(this.secrets, raw, headers[SIGNATURE_HEADER]);
    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new WebhookPayloadError('The body is not JSON');
    }
    const parsed = sandboxEventSchema.safeParse(body);
    if (!parsed.success) {
      throw new WebhookPayloadError(
        parsed.error.issues[0]?.message ?? 'Not a sandbox payment event',
      );
    }
    const event = parsed.data;
    return {
      eventId: event.id,
      reference: event.reference,
      transactionId: event.transactionId,
      outcome: SANDBOX_TYPES[event.type],
      amount: event.amount,
      reason: event.reason,
      cardLast4: event.cardLast4,
      payload: body,
    };
  }

  /** What the sandbox gateway sends: the body and its signature header. */
  sign(event: SandboxEvent): { raw: Buffer; headers: IncomingHttpHeaders } {
    const raw = Buffer.from(JSON.stringify(event));
    return {
      raw,
      headers: { [SIGNATURE_HEADER]: signPayload(this.secrets[0]!, raw) },
    };
  }
}

export function newSandboxEventId(): string {
  return `evt_${randomBytes(8).toString('hex')}`;
}

/**
 * SANDBOX_WEBHOOK_SECRET (several, comma-separated, while changing it).
 * Unset, a fixed one for local testing; in production a random one each
 * start, so only the API's own sandbox pages can sign.
 */
export function sandboxWebhookSecrets(config: ConfigService): string[] {
  const set = (config.get<string>('SANDBOX_WEBHOOK_SECRET') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (set.length) return set;
  return config.get<string>('NODE_ENV') === 'production'
    ? [randomBytes(32).toString('hex')]
    : [DEV_SANDBOX_WEBHOOK_SECRET];
}
export const DEV_SANDBOX_WEBHOOK_SECRET = 'careconnect-sandbox-webhook-secret';

/** The providers whose webhooks are taken: the sandbox only while it's the gateway. */
export const webhookVerifiersProvider: Provider = {
  provide: WEBHOOK_VERIFIERS,
  inject: [ConfigService, WALLET_GATEWAY],
  useFactory: (
    config: ConfigService,
    wallets: WalletGateway,
  ): Map<string, WebhookVerifier> => {
    const verifiers: WebhookVerifier[] = [];
    if (wallets.name === 'sandbox') {
      verifiers.push(new SandboxWebhookVerifier(sandboxWebhookSecrets(config)));
    }
    return new Map(verifiers.map((v) => [v.provider, v]));
  },
};
