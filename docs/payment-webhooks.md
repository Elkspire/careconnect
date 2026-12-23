# Payment webhooks

A payment provider tells us how a payment went by calling a webhook. This
covers the desk's JazzCash and Easypaisa requests (`payment_requests`, refs
`JC-…` and `EP-…`) and patients' in-app payments (`online_payments`, refs
`OP-…`). Only the sandbox provider is built. Real JazzCash, Easypaisa and
card adapters still need the merchant docs and secrets (see the end).

Needs migration 0071.

## The endpoint

`POST /payments/webhooks/:provider`. It's public, with no sign-in; the
signature is what counts. An unknown provider gets 404. The answer is always
200 `{ received, duplicate, status }` once the delivery is signed and
readable, even when nothing was applied. Otherwise the provider keeps
retrying something that will never change.

| What came in | Answer | Kept? |
| --- | --- | --- |
| No signature, wrong secret, body changed, more than 5 minutes old | 401 | No |
| Signed, but not a payload we read | 400 | No |
| Signed and readable | 200 | Yes, in `payment_webhook_events` |

## Signing (sandbox)

```
CareConnect-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
```

- The HMAC is over the raw bytes as sent. The API keeps the raw body
  (`rawBody: true` in `main.ts`, `api/index.ts` and the e2e app), so don't
  reformat the JSON before signing.
- `t` must be within 5 minutes of the API's clock, which stops replays.
- The header can carry several `v1=` values, and any one matching passes.
- `SANDBOX_WEBHOOK_SECRET` can list several secrets, comma-separated. To
  change it, add the new one, move the sender over, then drop the old one.
  Unset, it's `careconnect-sandbox-webhook-secret` locally and a random
  secret per start in production, so only the API's own sandbox pages can
  sign there.

The body:

```json
{
  "id": "evt_…",
  "type": "payment.approved",
  "reference": "OP-…",
  "transactionId": "SBX-…",
  "amount": 2000,
  "reason": null,
  "cardLast4": null
}
```

`type` is one of `payment.approved`, `payment.declined`, `payment.failed`
or `refund.succeeded`. It needs `reference`, `transactionId` or both.
`amount` is in whole rupees.

## Once only (idempotency)

`payment_webhook_events` is unique on `(provider, event id)`. Storing the
event and applying it happen in one transaction, and the insert skips a
duplicate. So a retry, or the same event arriving three times at once,
applies once. A repeat gets `duplicate: true` and the status stored the
first time. A different event id for a payment that's already settled is
stored as `ignored`.

## Finding the payment

1. By our reference: `OP-` means an online payment, anything else a desk
   request.
2. Otherwise by the provider's transaction ID (`gateway_txn_id`). We save it
   when the provider takes the request (`requestPayment` or `start`).

It only matches payments whose `gateway` is this provider.

- **Unmatched**: nothing found yet. This happens when a webhook arrives
  before we've saved the transaction ID. The event waits, and saving the ID
  later applies it (late matching). An admin can also match it by hand.
- **Mismatch**: found, but the amount differs, the transaction ID differs
  from the one saved, or another payment already has that ID. Nothing is
  applied, and it goes to the admin.

## What gets applied

| Payment is | Approved | Declined / failed |
| --- | --- | --- |
| Pending | Paid as usual | Closed with the reason |
| Closed or expired (**late**) | See below | Ignored |
| Already paid | Ignored | Ignored |

For a late approval, the provider has taken the patient's money after we
stopped waiting (the request expired, or the desk or patient cancelled it).

- If every bill on it still owes at least the amount, it's applied like a
  normal payment, with `late_at` set. A finished visit's bill that was sent
  to the app still counts.
- Otherwise (the desk took cash, say), nothing goes on the bill.
  `refund_status` becomes `due` and the money goes back through the
  provider once the transaction commits.

An in-app payment covering several bills is all or nothing: either every
bill takes its share, or the whole amount is refunded.

## Refunds

`due` → `sending` → `refunded` (settled at once), or `pending` (the provider
will confirm with `refund.succeeded`), or `failed` (an admin can retry).

- `refund_ref`, `refund_error` and `refunded_at` record how it went.
- The patient gets `payment_refunded` by email or SMS, but only if they have
  a CareConnect sign-in. Desk patients without one aren't told.
- Refunded payments were never applied, so they post nothing to the ledger.
- A refund stuck in `sending` (the API stopped mid-call) is only taken back
  by an admin's Retry. No job sweeps them.

### Refunds from the desk

A payment the patient made in the app can be refunded from Front desk →
Billing back through the provider, not just in cash (migration 0073):

- Only someone with the **Refunds** permission (`issueRefunds`). The owner
  always has it; receptionists and billing staff only once the owner turns
  it on. Without it the API answers 403 `refund_not_allowed`.
- Whole, single-bill payments only: a part refund is 409 `refund_whole`; a
  payment that paid several bills is 409 `refund_gateway` (give those back
  in cash).
- The `invoice_refunds` row has `via_gateway = true`. It skips the cash
  drawer and closed-day checks; Day close lists it as "refunded through the
  app". The payment's `refund_status` goes to `due` and is sent after
  commit, as above.
- Every refund, and every refused attempt, is in the audit trail (Refunds
  filter): `refund` with amount, method, receipt and reason, or
  `refund_refused` with the reason it was refused.

## Paying at booking

A doctor can ask for payment when a visit type is booked (Working hours →
"Paid when booked"; off by default). It only applies when the fee is above
0 and online payments are set up.

- Booking such a visit makes it `awaiting_payment` with `payment_due_at`
  10 minutes ahead (`PREPAY_HOLD_MS`). The slot is held meanwhile. Starting
  a payment stretches the hold to the payment's own expiry.
- The patient pays on `/patient/appointments/:id/pay`
  (`GET`/`POST /patients/me/appointments/:id/prepayment`). The payment is an
  `online_payments` row with `appointment_id` set.
- When it's approved and the visit is still held (even a little late), the
  invoice is opened, the payment is applied and the visit becomes `booked`,
  or `requested` if the doctor accepts bookings first.
- If the hold had already lapsed, or the visit was cancelled meanwhile, the
  payment is refunded through the provider instead.
- Holds that lapse are cancelled as "Not paid in time". They are tidied up
  when the patient's list loads, when a slot is booked, and by the no-show
  cron. Availability ignores lapsed holds anyway.

Cancelling a paid visit refunds it in full, automatically, to the wallet or
card (`automatic = true` on the refund):

- the patient cancels outside the clinic's cancellation window (inside it
  the app refuses, as before), or
- the clinic cancels or declines it, a request expires, or an account is
  deleted.

The cron's 5-minute sweep picks up any cancelled prepaid visit that has no
refund yet. The audit entry names whoever cancelled, or `system`.

## Admin → Payments

`/admin/payments`. The nav badge counts what needs a look plus refunds to
check.

- **Needs a look**: unmatched and mismatched events. Match one to a payment
  by reference (`JC-`, `EP-` or `OP-` and 16 hex digits), or dismiss it.
- **Refunds**: failed or stuck ones with Retry, then the ones refunded
  lately.
- **Latest webhooks**: the last 50, with status.

API: `GET /admin/payments`, `POST /admin/payments/webhooks/:eventId/match`
`{ reference }` (404 no such payment, 409 already matched),
`POST /admin/payments/webhooks/:eventId/dismiss`,
`POST /admin/payments/refunds/:kind/:id/retry` (`kind` is `request` or
`online`).

## Adding a real provider

1. Write a `WebhookVerifier` (`payment-webhooks.ts`). `provider` is the URL
   name and the `gateway` value on its payments. `verify(rawBody, headers)`
   checks the provider's own signature (JazzCash's `pp_SecureHash`, a card
   provider's header) and returns a `GatewayEvent`.
2. Register it in `webhookVerifiersProvider` when that gateway is set up.
3. Return the provider's transaction ID from `requestPayment` / `start`, and
   build `refund()` on its gateway.
4. Give the provider `https://<api>/payments/webhooks/<provider>`.
