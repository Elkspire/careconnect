import { randomBytes } from 'node:crypto';
import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { OnlinePaymentMethod } from '@careconnect/shared-types';
import {
  type GatewayRefund,
  type GatewayRefundResult,
  newSandboxTxnId,
  sandboxRefund,
} from './wallet-gateway';

/** How long a patient has to approve a wallet payment in the app. */
export const ONLINE_WALLET_TTL_MS = 5 * 60 * 1000;
/** A card has the provider's page and the bank's code to get through. */
export const ONLINE_CARD_TTL_MS = 15 * 60 * 1000;

export interface OnlinePaymentStart {
  /** Ours, sent as the provider's transaction reference. */
  providerRef: string;
  method: OnlinePaymentMethod;
  /** +92…, for a wallet. */
  mobile: string | null;
  /** Whole rupees. */
  amount: number;
  /** What the wallet or the card page says it's for. */
  description: string;
}

/**
 * Takes a patient's payment into CareConnect's own merchant account (not a
 * practice's): wallets get a request to approve on the phone; a card goes
 * to the provider's hosted page, so no card number ever reaches us. The
 * answer comes back as a signed webhook (PaymentWebhooksService).
 */
export interface OnlinePaymentGateway {
  /** Stored on each payment ('sandbox', ...). */
  readonly name: string;
  readonly enabled: boolean;
  /**
   * Where to send the patient for a card (null for a wallet), and the
   * provider's transaction ID when it gives one. Throws if unreachable.
   */
  start(payment: OnlinePaymentStart): Promise<OnlinePaymentStarted>;
  /** Sends money back (an approval that came when the bills no longer owed it). */
  refund(refund: GatewayRefund): Promise<GatewayRefundResult>;
}

export interface OnlinePaymentStarted {
  redirectUrl: string | null;
  transactionId: string | null;
}

export const ONLINE_GATEWAY = Symbol('ONLINE_GATEWAY');

/**
 * CareConnect's stand-in for the provider: sending does nothing; the web
 * app's public test pages (/sandbox/wallet/<ref>, /sandbox/card/<ref>) play
 * the patient's phone and the card page.
 */
export class SandboxOnlineGateway implements OnlinePaymentGateway {
  readonly name = 'sandbox';
  readonly enabled = true;
  start(): Promise<OnlinePaymentStarted> {
    // The web app knows its own sandbox pages; a real provider returns a URL.
    return Promise.resolve({
      redirectUrl: null,
      transactionId: newSandboxTxnId(),
    });
  }
  refund(): Promise<GatewayRefundResult> {
    return Promise.resolve(sandboxRefund());
  }
}

export class DisabledOnlineGateway implements OnlinePaymentGateway {
  readonly name = 'none';
  readonly enabled = false;
  start(): Promise<OnlinePaymentStarted> {
    return Promise.reject(new Error('No online payment gateway is set up'));
  }
  refund(): Promise<GatewayRefundResult> {
    return Promise.reject(new Error('No online payment gateway is set up'));
  }
}

/** "OP-" and 16 random hex digits: unguessable, as the sandbox pages are public. */
export function newOnlineRef(): string {
  return `OP-${randomBytes(8).toString('hex').toUpperCase()}`;
}

/** As the desk's wallets: PAYMENT_GATEWAY, else the sandbox everywhere but production. */
function chosenOnlineGateway(config: ConfigService): string {
  return (
    config.get<string>('PAYMENT_GATEWAY') ??
    (config.get<string>('NODE_ENV') === 'production' ? 'none' : 'sandbox')
  );
}

/** Whether patients can pay in the app at all (booking asks before holding a slot for it). */
export function onlinePaymentsEnabled(config: ConfigService): boolean {
  return chosenOnlineGateway(config) === 'sandbox';
}

export const onlineGatewayProvider: Provider = {
  provide: ONLINE_GATEWAY,
  inject: [ConfigService],
  useFactory: (config: ConfigService): OnlinePaymentGateway =>
    onlinePaymentsEnabled(config)
      ? new SandboxOnlineGateway()
      : new DisabledOnlineGateway(),
};

/**
 * The sandbox card page's test cards, as a provider's sandbox has them.
 * Anything else is refused, so a real card is never typed in and sent.
 */
export const SANDBOX_CARDS: Record<
  string,
  { approved: true } | { approved: false; reason: string }
> = {
  '4242424242424242': { approved: true },
  '5555555555554444': { approved: true },
  '4000000000000002': { approved: false, reason: 'The bank declined the card' },
  '4000000000009995': {
    approved: false,
    reason: 'Not enough money on the card',
  },
};
/** The bank's one-time code that the sandbox takes. */
export const SANDBOX_OTP = '123456';
