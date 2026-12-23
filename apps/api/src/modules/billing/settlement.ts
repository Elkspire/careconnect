import type { PaymentRequestStatus } from '@careconnect/shared-types';

/** The gateway's answer about one payment. */
export type GatewayOutcome =
  | { approved: true; cardLast4?: string | null }
  | { approved: false; reason: string; failed?: boolean };

/** What an answer did to a desk request or an in-app payment. */
export interface Settlement {
  /** The payment's status afterwards. */
  status: PaymentRequestStatus;
  /**
   * applied: it answered the payment in time. late: an approval after the
   * payment had closed. ignored: it had already been answered.
   */
  result: 'applied' | 'late' | 'ignored';
  /** The money came but the bills don't owe it: send it back. */
  refund: boolean;
  /** Why, for the webhook's record. */
  note?: string;
  /** A visit paid for as it was booked is now booked: tell everyone after commit. */
  visit?: string;
}

/** Said to the desk or the patient when the money goes back. */
export const ALREADY_SETTLED =
  'The bill was already settled, so this payment is being refunded';

/**
 * Applies waiting webhooks once a payment learns the gateway's transaction
 * ID. A token, so the billing services can reach PaymentWebhooksService
 * (which needs them) without a dependency loop: looked up at call time.
 */
export const WAITING_WEBHOOKS = Symbol('WAITING_WEBHOOKS');
export interface WaitingWebhooks {
  recordTransactionId(
    kind: 'request' | 'online',
    providerRef: string,
    gateway: string,
    transactionId: string | null,
  ): Promise<void>;
}
