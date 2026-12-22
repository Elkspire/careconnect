import { randomBytes } from 'node:crypto';
import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { WalletMethod } from '@careconnect/shared-types';

/** The sandbox MPIN that fails, so the "not enough balance" path can be tried. */
export const SANDBOX_DECLINE_MPIN = '0000';

/** How long the patient has to answer a request before it lapses. */
export const PAYMENT_REQUEST_TTL_MS = 5 * 60 * 1000;

export interface WalletRequest {
  /** Ours: the provider's transaction reference (JazzCash pp_TxnRefNo, Easypaisa orderId). */
  providerRef: string;
  method: WalletMethod;
  /** +92… */
  mobile: string;
  /** Whole rupees. */
  amount: number;
  /** What the patient's phone says it's for: the clinic's name. */
  description: string;
}

/** Money going back to the patient through the gateway that took it. */
export interface GatewayRefund {
  /** Ours: the payment's reference. */
  providerRef: string;
  /** The gateway's, when it gave one. */
  transactionId: string | null;
  /** Whole rupees: all of it. */
  amount: number;
}

export interface GatewayRefundResult {
  /** The gateway's reference for the refund. */
  refundRef: string;
  /** Done now; otherwise a "refunded" webhook confirms it later. */
  settled: boolean;
}

/**
 * Sends a "request to pay" to a patient's mobile wallet. The answer comes
 * back later as a signed webhook (PaymentWebhooksService), matched by our
 * reference or the transaction ID returned here; in the sandbox the test
 * page that plays the patient's phone sends it.
 *
 * Real JazzCash (MWALLET) and Easypaisa (initiate-ma-transaction) adapters
 * implement this once the clinic has merchant credentials.
 */
export interface WalletGateway {
  /** Stored on each request ('sandbox', 'jazzcash', ...). */
  readonly name: string;
  readonly enabled: boolean;
  /**
   * Throws if the provider can't be reached; the request is then marked
   * failed. Returns the provider's transaction ID when it gives one.
   */
  requestPayment(
    request: WalletRequest,
  ): Promise<{ transactionId: string | null }>;
  /** Sends money back (an approval that came when the bill no longer owed it). */
  refund(refund: GatewayRefund): Promise<GatewayRefundResult>;
}

export const WALLET_GATEWAY = Symbol('WALLET_GATEWAY');

/**
 * CareConnect's stand-in for both wallets: sending does nothing, and a
 * public test page (/payments/sandbox/<ref>) approves or declines it, as
 * the patient would on their phone.
 */
export class SandboxWalletGateway implements WalletGateway {
  readonly name = 'sandbox';
  readonly enabled = true;
  requestPayment(): Promise<{ transactionId: string | null }> {
    return Promise.resolve({ transactionId: newSandboxTxnId() });
  }
  refund(): Promise<GatewayRefundResult> {
    return Promise.resolve(sandboxRefund());
  }
}

/** The sandbox's own transaction IDs, as a real gateway returns them. */
export function newSandboxTxnId(): string {
  return `SBX-${randomBytes(6).toString('hex').toUpperCase()}`;
}

/** The sandbox gives everything back at once. */
export function sandboxRefund(): GatewayRefundResult {
  return {
    refundRef: `RF-${randomBytes(6).toString('hex').toUpperCase()}`,
    settled: true,
  };
}

/** No gateway set up: the desk can't send wallet requests. */
export class DisabledWalletGateway implements WalletGateway {
  readonly name = 'none';
  readonly enabled = false;
  requestPayment(): Promise<{ transactionId: string | null }> {
    return Promise.reject(new Error('No wallet gateway is set up'));
  }
  refund(): Promise<GatewayRefundResult> {
    return Promise.reject(new Error('No wallet gateway is set up'));
  }
}

/** "JC-" or "EP-" and 16 random hex digits: unguessable, as the sandbox page is public. */
export function newProviderRef(method: WalletMethod): string {
  const prefix = method === 'jazzcash' ? 'JC' : 'EP';
  return `${prefix}-${randomBytes(8).toString('hex').toUpperCase()}`;
}

/**
 * PAYMENT_GATEWAY picks the gateway. Unset, it's the sandbox everywhere
 * but production, where wallets stay off until it's set explicitly (so
 * the public sandbox page never runs there by accident).
 */
export const walletGatewayProvider: Provider = {
  provide: WALLET_GATEWAY,
  inject: [ConfigService],
  useFactory: (config: ConfigService): WalletGateway => {
    const chosen =
      config.get<string>('PAYMENT_GATEWAY') ??
      (config.get<string>('NODE_ENV') === 'production' ? 'none' : 'sandbox');
    return chosen === 'sandbox'
      ? new SandboxWalletGateway()
      : new DisabledWalletGateway();
  },
};
