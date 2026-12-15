-- A double-entry ledger: every rupee that moves, or is owed, as a balanced
-- transaction in an organisation's own books. Desk billing (0053-0055)
-- posts to it now; online payments and payouts will post to the same
-- tables, in the practice's books and CareConnect's own (the platform
-- organisation). See docs/ledger.md.

create type ledger_account_type as enum ('asset', 'liability', 'income', 'expense');

-- The chart of accounts, the same for every organisation.
create table ledger_accounts (
  code text primary key,
  type ledger_account_type not null,
  description text not null
);
insert into ledger_accounts (code, type, description) values
  ('cash', 'asset', 'Cash taken at the desk, without the drawer''s opening float'),
  ('jazzcash', 'asset', 'Paid into the practice''s JazzCash account'),
  ('easypaisa', 'asset', 'Paid into the practice''s Easypaisa account'),
  ('card', 'asset', 'Taken on the practice''s card machine'),
  ('bank', 'asset', 'Paid into the organisation''s bank account'),
  ('patients', 'asset', 'What patients owe; below zero, what they paid in advance'),
  ('payers', 'asset', 'What payers owe on claims'),
  ('service_income', 'income', 'Finished visits at full price'),
  ('discounts', 'income', 'Discounts given, taken off income'),
  ('claim_shortfall', 'expense', 'Claimed, but rejected or not approved by the payer'),
  ('cash_over_short', 'expense', 'Cash counted under (or, below zero, over) what was expected'),
  -- Online payments and payouts; nothing posts to these yet.
  ('due_from_careconnect', 'asset', 'A practice''s online payments, held by CareConnect until paid out'),
  ('commission', 'expense', 'What CareConnect charges a practice on online payments'),
  ('gateway_fees', 'expense', 'What payment providers charge on online payments'),
  ('gateway', 'asset', 'CareConnect''s: collected by payment providers, not yet in its bank'),
  ('owed_to_partners', 'liability', 'CareConnect''s: online payments owed to clinics, labs and pharmacies'),
  ('commission_income', 'income', 'CareConnect''s: commission earned on online payments');

create type ledger_transaction_kind as enum (
  'payment', 'visit', 'claim', 'day_close', 'day_reopen',
  -- Not used yet: paid online, the provider paying CareConnect, CareConnect paying a partner.
  'online_payment', 'gateway_settlement', 'payout'
);

create table ledger_transactions (
  id uuid primary key default gen_random_uuid(),
  -- Whose books.
  organisation_id uuid not null references organisations (id) on delete cascade,
  branch_id uuid references branches (id) on delete set null,
  kind ledger_transaction_kind not null,
  -- The row that caused it: invoice_payments (payment), invoices (visit),
  -- insurance_claim_events (claim), day_closes. Not a foreign key: the
  -- books stay as they are whatever happens to it.
  source_id uuid not null,
  -- When the money moved or was earned, not when it was written here.
  occurred_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  -- Posting the same thing again (a webhook sent twice) does nothing.
  unique (organisation_id, kind, source_id)
);
create index ledger_transactions_occurred_idx on ledger_transactions (organisation_id, occurred_at);

-- Whole rupees: a debit is above zero, a credit below. A transaction's
-- lines add up to zero, and an account's lines add up to its balance.
create table ledger_lines (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references ledger_transactions (id) on delete cascade,
  account text not null references ledger_accounts (code),
  amount integer not null check (amount <> 0),
  -- Which payer owes it.
  payer patient_payer check (payer <> 'self_pay'),
  -- Which clinic, lab or pharmacy it's owed to. One with money in
  -- CareConnect's books can't be deleted.
  partner_id uuid references organisations (id),
  constraint ledger_lines_payer check ((account = 'payers') = (payer is not null)),
  constraint ledger_lines_partner check ((account = 'owed_to_partners') = (partner_id is not null))
);
create index ledger_lines_transaction_idx on ledger_lines (transaction_id);
create index ledger_lines_partner_idx on ledger_lines (partner_id) where partner_id is not null;

-- Checked as the database transaction commits, once all the lines are in.
create or replace function public.check_ledger_balanced()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  checked uuid;
  lines integer;
  total bigint;
begin
  if tg_table_name = 'ledger_lines' then
    checked := new.transaction_id;
  else
    checked := new.id;
  end if;
  select count(*), coalesce(sum(l.amount), 0) into lines, total
  from public.ledger_lines l where l.transaction_id = checked;
  if lines < 2 or total <> 0 then
    raise exception 'Ledger transaction % doesn''t balance (% lines, off by %)', checked, lines, total
      using errcode = 'check_violation';
  end if;
  return null;
end;
$$;

create constraint trigger ledger_transactions_balanced
  after insert on ledger_transactions
  deferrable initially deferred
  for each row execute function public.check_ledger_balanced();

create constraint trigger ledger_lines_balanced
  after insert on ledger_lines
  deferrable initially deferred
  for each row execute function public.check_ledger_balanced();

-- Nothing in the books is edited or removed: a mistake is put right with
-- another transaction. Only foreign keys get through (a deleted
-- organisation's books, a deleted user's name), which run inside another
-- trigger.
create or replace function public.keep_ledger()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if pg_trigger_depth() > 1 then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  raise exception 'The ledger can''t be changed; post a correcting transaction'
    using errcode = 'restrict_violation';
end;
$$;

create trigger ledger_transactions_keep
  before update or delete on ledger_transactions
  for each row execute function public.keep_ledger();

create trigger ledger_lines_keep
  before update or delete on ledger_lines
  for each row execute function public.keep_ledger();

-- Only the API reads or writes these.
alter table ledger_accounts enable row level security;
alter table ledger_transactions enable row level security;
alter table ledger_lines enable row level security;

-- ---- what was recorded before the ledger ----

-- One transaction from [{account, amount, payer}]; lines of 0 are dropped.
-- 1 if it was posted, 0 if it already had been or there was nothing in it.
create or replace function public.ledger_post_recorded(
  p_organisation uuid, p_branch uuid, p_kind public.ledger_transaction_kind,
  p_source uuid, p_occurred timestamptz, p_by uuid, p_lines jsonb
)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  posted uuid;
begin
  if not exists (
    select 1 from jsonb_to_recordset(p_lines) as l(amount integer) where l.amount <> 0
  ) then
    return 0;
  end if;
  insert into public.ledger_transactions
    (organisation_id, branch_id, kind, source_id, occurred_at, created_by)
  values (p_organisation, p_branch, p_kind, p_source, p_occurred, p_by)
  on conflict (organisation_id, kind, source_id) do nothing
  returning id into posted;
  if posted is null then
    return 0;
  end if;
  insert into public.ledger_lines (transaction_id, account, amount, payer)
  select posted, l.account, l.amount, l.payer
  from jsonb_to_recordset(p_lines) as l(account text, amount integer, payer public.patient_payer)
  where l.amount <> 0;
  return 1;
end;
$$;

-- Posts whatever desk billing has recorded that the books don't have: all
-- of it the first time. Safe to run again, and worth it once the API that
-- posts for itself is live, for anything the old one took in between.
-- The same sums as apps/api/src/modules/billing/ledger-postings.ts.
create or replace function public.ledger_catch_up()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  r record;
  posted integer := 0;
begin
  -- Nothing is recorded (and posted by the API) while this adds up.
  lock table public.invoices, public.invoice_payments, public.insurance_claims, public.day_closes
    in share row exclusive mode;

  for r in
    select p.*, i.branch_id
    from public.invoice_payments p join public.invoices i on i.id = p.invoice_id
    order by p.received_at
  loop
    posted := posted + public.ledger_post_recorded(
      r.organisation_id, r.branch_id, 'payment', r.id, r.received_at, r.received_by,
      jsonb_build_array(
        jsonb_build_object('account', r.method, 'amount', r.amount),
        jsonb_build_object('account', 'patients', 'amount', -r.amount)
      )
    );
  end loop;

  for r in
    select i.id, i.organisation_id, i.branch_id, i.payer, i.updated_at, i.created_by,
      s.subtotal,
      round((s.subtotal - s.cover) * i.discount_percent / 100.0)::integer as discount,
      -- The claim can be more than the cover: the patient's share billed
      -- to the payer too.
      coalesce(c.amount, s.cover) as by_payer
    from public.invoices i
    join public.appointments a on a.id = i.appointment_id and a.status = 'completed'
    cross join lateral (
      select coalesce(sum(it.price), 0)::integer as subtotal,
        coalesce(sum(round(it.price * it.cover_percent / 100.0)), 0)::integer as cover
      from public.invoice_items it where it.invoice_id = i.id
    ) s
    left join public.insurance_claims c on c.invoice_id = i.id
    order by i.updated_at
  loop
    posted := posted + public.ledger_post_recorded(
      r.organisation_id, r.branch_id, 'visit', r.id, r.updated_at, r.created_by,
      jsonb_build_array(
        jsonb_build_object('account', 'patients', 'amount', r.subtotal - r.discount - r.by_payer),
        jsonb_build_object('account', 'payers', 'amount', r.by_payer, 'payer', nullif(r.payer, 'self_pay')),
        jsonb_build_object('account', 'discounts', 'amount', r.discount),
        jsonb_build_object('account', 'service_income', 'amount', -r.subtotal)
      )
    );
  end loop;

  -- Where each claim has got to, less what the books already say of it.
  for r in
    select c.organisation_id, c.branch_id, c.payer, c.updated_at, e.id as event_id, e.created_by,
      case when c.status = 'paid' then c.approved_amount else 0 end - has.bank as bank,
      case
        when c.status in ('approved', 'paid') then c.amount - c.approved_amount
        when c.status = 'rejected' then c.amount
        else 0
      end - has.shortfall as shortfall
    from public.insurance_claims c
    cross join lateral (
      select ev.id, ev.created_by from public.insurance_claim_events ev
      where ev.claim_id = c.id order by ev.created_at desc limit 1
    ) e
    cross join lateral (
      select coalesce(sum(l.amount) filter (where l.account = 'bank'), 0)::integer as bank,
        coalesce(sum(l.amount) filter (where l.account = 'claim_shortfall'), 0)::integer as shortfall
      from public.insurance_claim_events ev
      join public.ledger_transactions t on t.kind = 'claim' and t.source_id = ev.id
        and t.organisation_id = c.organisation_id
      join public.ledger_lines l on l.transaction_id = t.id
      where ev.claim_id = c.id
    ) has
    order by c.updated_at
  loop
    posted := posted + public.ledger_post_recorded(
      r.organisation_id, r.branch_id, 'claim', r.event_id, r.updated_at, r.created_by,
      jsonb_build_array(
        jsonb_build_object('account', 'bank', 'amount', r.bank),
        jsonb_build_object('account', 'claim_shortfall', 'amount', r.shortfall),
        jsonb_build_object('account', 'payers', 'amount', -(r.bank + r.shortfall), 'payer', r.payer)
      )
    );
  end loop;

  for r in
    select d.*, d.counted_cash - d.expected_cash as over,
      -- In the day's own books, even if it was closed later.
      ((d.business_date + 1)::timestamp at time zone 'Asia/Karachi') - interval '1 second' as day_end
    from public.day_closes d
    order by d.closed_at
  loop
    posted := posted + public.ledger_post_recorded(
      r.organisation_id, r.branch_id, 'day_close', r.id, least(r.closed_at, r.day_end), r.closed_by,
      jsonb_build_array(
        jsonb_build_object('account', 'cash', 'amount', r.over),
        jsonb_build_object('account', 'cash_over_short', 'amount', -r.over)
      )
    );
    if r.reopened_at is not null then
      posted := posted + public.ledger_post_recorded(
        r.organisation_id, r.branch_id, 'day_reopen', r.id, least(r.reopened_at, r.day_end), r.reopened_by,
        jsonb_build_array(
          jsonb_build_object('account', 'cash', 'amount', -r.over),
          jsonb_build_object('account', 'cash_over_short', 'amount', r.over)
        )
      );
    end if;
  end loop;

  return posted;
end;
$$;

revoke execute on function public.ledger_post_recorded(uuid, uuid, public.ledger_transaction_kind, uuid, timestamptz, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.ledger_catch_up() from public, anon, authenticated;

select public.ledger_catch_up();
