-- Bills the patient pays in the app: for a visit still going on, or one the
-- desk sent to the app at the end of the visit. Paid by JazzCash, Easypaisa
-- or card through CareConnect's own payment account (the practice is paid
-- out later: see docs/ledger.md), for one bill or several at once.

-- The desk finished the visit and left the patient's share to pay in the app.
alter table invoices
  add column sent_to_patient_at timestamptz,
  add column sent_to_patient_by uuid references auth.users (id) on delete set null,
  -- The payer's own reference for the cover, e.g. a Sehat Card check the
  -- patient made in the app; it goes on the claim.
  add column payer_reference text;
create index invoices_sent_to_patient_idx on invoices (branch_id) where sent_to_patient_at is not null;

-- One payment by the patient, covering one bill or more (Pay all).
create table online_payments (
  id uuid primary key default gen_random_uuid(),
  -- Who paid: the account holder, for themselves and their family.
  account_id uuid not null references patients (id) on delete cascade,
  method payment_method not null check (method in ('jazzcash', 'easypaisa', 'card')),
  -- The wallet's mobile account, +92…; none for a card.
  mobile text,
  amount integer not null check (amount > 0),
  status payment_request_status not null default 'pending',
  gateway text not null,
  -- Ours, sent to the provider as its transaction reference. Unguessable:
  -- the sandbox's test pages are public.
  provider_ref text not null unique,
  failure_reason text,
  -- The card's last four digits, as the provider reports them. Nothing more
  -- of a card is ever sent to CareConnect.
  card_last4 text check (card_last4 ~ '^\d{4}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  resolved_at timestamptz,
  check ((method = 'card') = (mobile is null))
);
create index online_payments_account_idx on online_payments (account_id, created_at desc);

-- Each bill in it, at the balance the patient saw.
create table online_payment_items (
  online_payment_id uuid not null references online_payments (id) on delete cascade,
  invoice_id uuid not null references invoices (id) on delete cascade,
  amount integer not null check (amount > 0),
  -- Its payment on the invoice, once approved.
  payment_id uuid references invoice_payments (id) on delete set null,
  primary key (online_payment_id, invoice_id)
);
create index online_payment_items_invoice_idx on online_payment_items (invoice_id);

-- A payment on an invoice that came in through the app, not the desk: it's
-- not in the drawer, and CareConnect holds the money until the payout.
alter table invoice_payments
  add column online_payment_id uuid references online_payments (id) on delete set null;

alter table online_payments enable row level security;
alter table online_payment_items enable row level security;

-- A finished bill's payer changed afterwards (the patient used their Sehat
-- Card in the app): the difference to what the visit posted.
alter type ledger_transaction_kind add value 'payer_change';

-- Online money has moved by the time it's recorded, as a wallet's has, so a
-- closed day never turns it away (it isn't in the drawer either).
create or replace function public.keep_closed_payments()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  branch uuid;
begin
  if tg_op = 'INSERT' then
    if new.method not in ('cash', 'card') or new.online_payment_id is not null then
      return new;
    end if;
  elsif tg_op = 'UPDATE' then
    -- Not the sums, e.g. a deleted user's name being cleared.
    if (new.invoice_id, new.amount, new.method, new.received_at)
      is not distinct from (old.invoice_id, old.amount, old.method, old.received_at) then
      return new;
    end if;
  end if;

  if tg_op <> 'INSERT' then
    -- Already gone when its invoice is what's being deleted: see 0057.
    select i.branch_id into branch from public.invoices i where i.id = old.invoice_id;
    if public.is_day_closed(branch, old.received_at) then
      raise exception 'That day is closed; its payments can''t be changed'
        using errcode = 'restrict_violation';
    end if;
  end if;
  if tg_op <> 'DELETE' then
    select i.branch_id into branch from public.invoices i where i.id = new.invoice_id;
    if public.is_day_closed(branch, new.received_at) then
      raise exception 'That day is closed; its payments can''t be changed'
        using errcode = 'restrict_violation';
    end if;
    return new;
  end if;
  return old;
end;
$$;
