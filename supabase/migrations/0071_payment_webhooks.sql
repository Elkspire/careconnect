-- Signed payment webhooks: the gateway's own answer about a payment.
--
-- Every verified delivery is kept once (provider + its event id), so a
-- retried webhook changes nothing. It's matched to the desk's wallet
-- request or the patient's in-app payment by our reference (JC-/EP-/OP-)
-- or, failing that, by the gateway's own transaction ID, which can arrive
-- before we know it: then it waits as unmatched until we do.
--
-- An approval can come after we gave up on the payment (it expired, or the
-- patient cancelled). If the bills still owe it, it's applied as if it had
-- come in time; if they don't any more, the money goes back through the
-- gateway (refund_status).

alter table payment_requests
  add column gateway_txn_id text,
  add column late_at timestamptz,
  add column refund_status text
    check (refund_status in ('due', 'sending', 'pending', 'refunded', 'failed')),
  add column refund_ref text,
  add column refund_error text,
  add column refunded_at timestamptz;

alter table online_payments
  add column gateway_txn_id text,
  add column late_at timestamptz,
  add column refund_status text
    check (refund_status in ('due', 'sending', 'pending', 'refunded', 'failed')),
  add column refund_ref text,
  add column refund_error text,
  add column refunded_at timestamptz;

create unique index payment_requests_gateway_txn_idx
  on payment_requests (gateway, gateway_txn_id) where gateway_txn_id is not null;
create unique index online_payments_gateway_txn_idx
  on online_payments (gateway, gateway_txn_id) where gateway_txn_id is not null;
create index payment_requests_refund_idx
  on payment_requests (refund_status) where refund_status is not null;
create index online_payments_refund_idx
  on online_payments (refund_status) where refund_status is not null;

-- applied: it answered the payment. late: an approval after we'd closed it
-- (applied or refunded, see the payment). ignored: nothing to do (already
-- answered). unmatched: no payment found yet. mismatch: found, but the
-- amount or transaction ID disagrees; a person looks at it.
create type payment_webhook_status as enum ('applied', 'late', 'ignored', 'unmatched', 'mismatch');

create table payment_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  event_id text not null,
  reference text,
  transaction_id text,
  outcome text not null check (outcome in ('approved', 'declined', 'failed', 'refunded')),
  amount integer check (amount > 0),
  -- What the gateway said, read out of the payload: kept so an event that
  -- waited for its payment can be applied later.
  reason text,
  card_last4 text check (card_last4 ~ '^[0-9]{4}$'),
  status payment_webhook_status not null,
  note text,
  payload jsonb not null,
  payment_request_id uuid references payment_requests (id) on delete set null,
  online_payment_id uuid references online_payments (id) on delete set null,
  received_at timestamptz not null default now(),
  -- An unmatched or mismatched event a CareConnect admin dealt with.
  resolved_at timestamptz,
  resolved_by uuid references auth.users (id) on delete set null,
  unique (provider, event_id),
  check (reference is not null or transaction_id is not null)
);

create index payment_webhook_events_waiting_idx
  on payment_webhook_events (provider, transaction_id) where status = 'unmatched';
create index payment_webhook_events_received_idx
  on payment_webhook_events (received_at desc);

-- The API (service role) only.
alter table payment_webhook_events enable row level security;
