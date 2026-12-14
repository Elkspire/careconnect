-- Billing at the front desk: the practice's price list (services beyond
-- the consultation), its discount presets, how much each payer (Sehat
-- Card, an insurer, a corporate panel) covers, and one invoice per visit
-- with the payments taken against it. CareConnect records payments; it
-- doesn't move money.

create type service_category as enum ('consultation', 'procedure', 'lab', 'imaging', 'other');
create type payment_method as enum ('cash', 'jazzcash', 'easypaisa', 'card');

-- Amounts are whole rupees throughout.

create table billable_services (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  category service_category not null,
  price integer not null check (price between 0 and 10000000),
  created_at timestamptz not null default now()
);
create unique index billable_services_name_unique on billable_services (organisation_id, lower(name));

create table discount_presets (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  percent smallint not null check (percent between 1 and 100),
  created_at timestamptz not null default now()
);
create unique index discount_presets_name_unique on discount_presets (organisation_id, lower(name));

-- What share of a category a payer pays. No row: the patient pays it all.
create table payer_cover_rules (
  organisation_id uuid not null references organisations (id) on delete cascade,
  payer patient_payer not null check (payer <> 'self_pay'),
  category service_category not null,
  percent smallint not null check (percent between 1 and 100),
  primary key (organisation_id, payer, category)
);

-- One per visit, opened the first time the desk looks at it.
create table invoices (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  branch_id uuid not null references branches (id) on delete cascade,
  appointment_id uuid not null unique references appointments (id) on delete cascade,
  -- INV-<number>, counted per practice (the trigger below sets it).
  number integer not null default 0,
  payer patient_payer not null default 'self_pay',
  -- The preset as it was when picked, so renaming it later changes nothing here.
  discount_name text,
  discount_percent smallint not null default 0 check (discount_percent between 0 and 100),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  -- Touched on every change to its lines or payments: other desks reload.
  updated_at timestamptz not null default now(),
  unique (organisation_id, number),
  constraint invoices_discount check ((discount_percent = 0) = (discount_name is null))
);

create table invoice_items (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices (id) on delete cascade,
  service_id uuid references billable_services (id) on delete set null,
  -- The visit's own consultation fee: always there, can't be removed.
  is_visit_fee boolean not null default false,
  description text not null,
  category service_category not null,
  price integer not null check (price >= 0),
  -- The payer's share when it was added (or the payer last changed).
  cover_percent smallint not null default 0 check (cover_percent between 0 and 100),
  added_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index invoice_items_invoice_idx on invoice_items (invoice_id);
create unique index invoice_items_one_visit_fee on invoice_items (invoice_id) where is_visit_fee;

create table invoice_payments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  invoice_id uuid not null references invoices (id) on delete cascade,
  -- RCP-<number>, counted per practice.
  number integer not null default 0,
  amount integer not null check (amount > 0),
  method payment_method not null,
  -- Cash handed over, for the change to give back.
  cash_received integer check (cash_received >= amount),
  received_by uuid references auth.users (id) on delete set null,
  received_at timestamptz not null default now(),
  unique (organisation_id, number),
  constraint invoice_payments_cash check (cash_received is null or method = 'cash')
);
create index invoice_payments_invoice_idx on invoice_payments (invoice_id);
create index invoice_payments_received_idx on invoice_payments (organisation_id, received_at);

-- The next invoice or receipt number in the practice. Two desks taking
-- payments at once wait for each other here.
create or replace function public.issue_billing_number()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(tg_table_name || ':' || new.organisation_id::text, 0));
  execute format('select coalesce(max(number), 0) + 1 from public.%I where organisation_id = $1', tg_table_name)
    into new.number
    using new.organisation_id;
  return new;
end;
$$;

create trigger invoices_issue_number
  before insert on invoices
  for each row execute function public.issue_billing_number();

create trigger invoice_payments_issue_number
  before insert on invoice_payments
  for each row execute function public.issue_billing_number();

-- Opened, changed or paid: the branch's desk screens reload (0038).
create trigger invoices_queue_signal
  after insert or update or delete on public.invoices
  for each row execute function public.signal_queue_change();

-- Only the API reads or writes these.
alter table billable_services enable row level security;
alter table discount_presets enable row level security;
alter table payer_cover_rules enable row level security;
alter table invoices enable row level security;
alter table invoice_items enable row level security;
alter table invoice_payments enable row level security;
