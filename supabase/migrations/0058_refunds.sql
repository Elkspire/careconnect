-- Giving money back at the desk: an advance on a visit that was then
-- cancelled, or all or part of what was paid for one that's finished.
-- CareConnect records the refund; the desk hands over the cash, or
-- reverses it on the card machine or in the wallet's own app.

create table invoice_refunds (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  invoice_id uuid not null references invoices (id) on delete cascade,
  payment_id uuid not null references invoice_payments (id) on delete cascade,
  -- RFD-<number>, counted per practice (0053's trigger).
  number integer not null default 0,
  amount integer not null check (amount > 0),
  -- How it went back: the way it was paid, or in cash.
  method payment_method not null,
  reason text not null check (char_length(btrim(reason)) between 1 and 200),
  -- The card machine's or the wallet's own reference for it.
  reference text check (char_length(reference) <= 40),
  refunded_by uuid references auth.users (id) on delete set null,
  refunded_at timestamptz not null default now(),
  unique (organisation_id, number)
);
create index invoice_refunds_invoice_idx on invoice_refunds (invoice_id);
create index invoice_refunds_payment_idx on invoice_refunds (payment_id);
create index invoice_refunds_refunded_idx on invoice_refunds (organisation_id, refunded_at);

create trigger invoice_refunds_issue_number
  before insert on invoice_refunds
  for each row execute function public.issue_billing_number();

-- Only the API reads or writes these.
alter table invoice_refunds enable row level security;

-- A refund is final, like the cash it records, and none is added to a
-- closed day. Foreign keys get through: they run inside another trigger.
create or replace function public.keep_refunds()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if public.is_day_closed(
      (select i.branch_id from public.invoices i where i.id = new.invoice_id), new.refunded_at
    ) then
      raise exception 'That day is closed; nothing can be refunded in it'
        using errcode = 'restrict_violation';
    end if;
    return new;
  end if;
  if pg_trigger_depth() > 1 then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  raise exception 'A refund can''t be changed'
    using errcode = 'restrict_violation';
end;
$$;

create trigger invoice_refunds_keep
  before insert or update or delete on invoice_refunds
  for each row execute function public.keep_refunds();

-- As 0057 has it, and refunds too: an invoice with money in or out on a
-- closed day can't be deleted.
create or replace function public.keep_closed_invoices()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from public.organisations o where o.id = old.organisation_id)
    and (
      exists (
        select 1 from public.invoice_payments p
        where p.invoice_id = old.id and public.is_day_closed(old.branch_id, p.received_at)
      )
      or exists (
        select 1 from public.invoice_refunds r
        where r.invoice_id = old.id and public.is_day_closed(old.branch_id, r.refunded_at)
      )
    ) then
    raise exception 'This invoice was paid or refunded on a day that''s closed; it can''t be deleted'
      using errcode = 'restrict_violation';
  end if;
  return old;
end;
$$;

-- The drawer's expected cash is less what was handed back.
alter table day_closes
  add column cash_refunds integer not null default 0 check (cash_refunds >= 0);
alter table day_closes drop column expected_cash;
alter table day_closes
  add column expected_cash integer generated always as (opening_float + cash_payments - cash_refunds) stored;

-- The ledger (0056). An advance goes back out of what the patient is owed;
-- a finished visit was already earned, so its refund comes off income.
alter type ledger_transaction_kind add value 'refund';
insert into ledger_accounts (code, type, description) values
  ('refunds', 'income', 'Given back after a visit was finished, taken off income');
