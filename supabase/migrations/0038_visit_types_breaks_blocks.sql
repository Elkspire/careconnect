-- Visit types with their own fees, weekly breaks and one-off blocks.

-- How a visit happens.
create type visit_type as enum ('in_clinic', 'video', 'audio', 'home');

-- The visit types a doctor offers at a branch, each at its own fee (PKR).
-- practitioner_clinic.consultation_fee stays as the lowest of these: the
-- "from" fee the directory lists and filters on.
create table practice_visit_types (
  practitioner_clinic_id uuid not null references practitioner_clinic (id) on delete cascade,
  visit_type visit_type not null,
  fee numeric(10, 2) not null check (fee >= 0),
  primary key (practitioner_clinic_id, visit_type)
);

-- Everyone offered in-clinic visits at their one fee until now.
insert into practice_visit_types (practitioner_clinic_id, visit_type, fee)
select id, 'in_clinic', consultation_fee from practitioner_clinic;

-- Weekly breaks: [{ "label", "days": ["mon", ...], "start": "13:00", "end": "14:00" }].
alter table practitioner_clinic
  add column breaks jsonb not null default '[]'::jsonb;

-- What was booked: the visit type, the fee quoted at booking (so a later
-- fee change doesn't rewrite what a patient was told) and, for a home
-- visit, where to go. Earlier appointments were all in-clinic; their fee
-- wasn't recorded.
alter table appointments
  add column visit_type visit_type not null default 'in_clinic',
  add column fee numeric(10, 2),
  add column visit_address text,
  add constraint appointments_home_visit_address
    check (visit_type <> 'home' or visit_address is not null);

-- One-off blocks in a doctor's diary at a branch: an operation, a meeting.
create table schedule_blocks (
  id uuid primary key default gen_random_uuid(),
  practitioner_id uuid not null references practitioners (id) on delete cascade,
  branch_id uuid not null references branches (id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint schedule_blocks_order check (ends_at > starts_at)
);
create index schedule_blocks_practitioner_idx
  on schedule_blocks (practitioner_id, branch_id, starts_at);

-- Only the API reads or writes these.
alter table practice_visit_types enable row level security;
alter table schedule_blocks enable row level security;
