-- Taking payment at the desk, beyond cash (0053): JazzCash / Easypaisa
-- "request to pay" sent to the patient's phone, the card machine's approval
-- code, and insurance claims for what a payer (Sehat Card, an insurer, a
-- panel) owes. Wallet requests go through a gateway; until the clinic has
-- merchant credentials it is CareConnect's sandbox, where a test page plays
-- the patient's phone.

-- The POS slip's approval code, or the wallet's transaction id.
alter table invoice_payments add column reference text check (char_length(reference) <= 40);

create type payment_request_status as enum ('pending', 'approved', 'declined', 'expired', 'cancelled', 'failed');

create table payment_requests (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  branch_id uuid not null references branches (id) on delete cascade,
  invoice_id uuid not null references invoices (id) on delete cascade,
  method payment_method not null check (method in ('jazzcash', 'easypaisa')),
  -- The wallet's mobile number, +92…
  mobile text not null check (mobile ~ '^\+92\d{10}$'),
  amount integer not null check (amount > 0),
  status payment_request_status not null default 'pending',
  -- 'sandbox', or the real provider once set up.
  gateway text not null,
  -- The gateway's id for it; the sandbox's test page is found by this.
  provider_ref text not null unique,
  failure_reason text,
  -- The payment it became.
  payment_id uuid references invoice_payments (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  resolved_at timestamptz,
  constraint payment_requests_resolved check ((status = 'pending') = (resolved_at is null))
);
create index payment_requests_invoice_idx on payment_requests (invoice_id);
-- One waiting request per invoice.
create unique index payment_requests_one_pending on payment_requests (invoice_id) where status = 'pending';

create type claim_status as enum ('submitted', 'in_review', 'query_raised', 'approved', 'rejected', 'paid');

-- What a payer owes for a visit, raised when the visit is paid off at the desk.
create table insurance_claims (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  branch_id uuid not null references branches (id) on delete cascade,
  invoice_id uuid not null unique references invoices (id) on delete cascade,
  -- CL-<number>, counted per practice (0053's trigger).
  number integer not null default 0,
  payer patient_payer not null check (payer <> 'self_pay'),
  amount integer not null check (amount > 0),
  status claim_status not null default 'submitted',
  -- What the payer agreed to (approved / paid); may be less than asked.
  approved_amount integer check (approved_amount >= 0 and approved_amount <= amount),
  -- The payer's own reference for it.
  payer_reference text check (char_length(payer_reference) <= 60),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, number),
  constraint insurance_claims_approved check (status not in ('approved', 'paid') or approved_amount is not null)
);
create index insurance_claims_branch_idx on insurance_claims (branch_id, status);

-- Each step a claim took: who moved it, and why (a query, a rejection).
create table insurance_claim_events (
  id uuid primary key default gen_random_uuid(),
  claim_id uuid not null references insurance_claims (id) on delete cascade,
  status claim_status not null,
  note text check (char_length(note) <= 500),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index insurance_claim_events_claim_idx on insurance_claim_events (claim_id, created_at);

create trigger insurance_claims_issue_number
  before insert on insurance_claims
  for each row execute function public.issue_billing_number();

-- Sent, approved, declined; a claim moved: the branch's desk screens reload (0038).
create trigger payment_requests_queue_signal
  after insert or update or delete on public.payment_requests
  for each row execute function public.signal_queue_change();
create trigger insurance_claims_queue_signal
  after insert or update or delete on public.insurance_claims
  for each row execute function public.signal_queue_change();

-- Only the API reads or writes these.
alter table payment_requests enable row level security;
alter table insurance_claims enable row level security;
alter table insurance_claim_events enable row level security;
