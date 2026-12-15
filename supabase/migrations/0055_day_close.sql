-- The clinic's NTN on receipts, and closing the day at the front desk:
-- the cash that should be in the drawer against the cash counted.

-- Its own table, not a column on organisations, which anyone can read: a
-- doctor practising as an individual files under their CNIC.
create table practice_billing_details (
  organisation_id uuid primary key references organisations (id) on delete cascade,
  -- FBR's National Tax Number (1234567-8), or an individual's CNIC.
  ntn text check (ntn ~ '^([A-Z0-9][0-9]{6}-[0-9]|[0-9]{5}-[0-9]{7}-[0-9])$'),
  updated_at timestamptz not null default now()
);

-- What each branch's drawer starts the day with, for change. The owner
-- sets it, so the desk can't make a shortage disappear by changing it.
create table branch_cash_drawers (
  branch_id uuid primary key references branches (id) on delete cascade,
  opening_float integer not null default 0 check (opening_float between 0 and 10000000),
  updated_at timestamptz not null default now()
);

-- A branch's day, closed. Nothing more is paid in that day unless the
-- owner reopens it; a reopened close is kept, and the day is closed again
-- with a new row.
create table day_closes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  branch_id uuid not null references branches (id) on delete cascade,
  -- The day in Pakistan.
  business_date date not null,
  -- As they were at the close.
  opening_float integer not null check (opening_float >= 0),
  cash_payments integer not null check (cash_payments >= 0),
  expected_cash integer generated always as (opening_float + cash_payments) stored,
  counted_cash integer not null check (counted_cash >= 0),
  -- For the owner: why the drawer is over or short.
  note text check (char_length(note) <= 500),
  closed_by uuid references auth.users (id) on delete set null,
  closed_at timestamptz not null default now(),
  reopened_by uuid references auth.users (id) on delete set null,
  reopened_at timestamptz
);
create unique index day_closes_one_per_day on day_closes (branch_id, business_date) where reopened_at is null;

-- Closed or reopened: the branch's desk screens reload (0038).
create trigger day_closes_queue_signal
  after insert or update or delete on public.day_closes
  for each row execute function public.signal_queue_change();

-- Only the API reads or writes these.
alter table practice_billing_details enable row level security;
alter table branch_cash_drawers enable row level security;
alter table day_closes enable row level security;
