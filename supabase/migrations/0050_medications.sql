-- A patient's medicines as their practice keeps them (the record's
-- Medications tab), and the doses the patient, or the family account
-- holder, checks off at home: what adherence is worked out from.
-- (0049 is the vitals targets migration on another branch.)

create type medication_frequency as enum ('daily', 'specific_days', 'as_needed');
create type medication_timing as enum ('before_meal', 'with_meal', 'after_meal', 'empty_stomach', 'bedtime');

create table medications (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  -- The branch that added it; staff names are looked up there.
  branch_id uuid references branches (id) on delete set null,
  patient_id uuid not null references patients (id) on delete cascade,
  family_member_id uuid references family_members (id) on delete cascade,
  drug_name text not null,
  dose text,
  frequency medication_frequency not null,
  -- Doses a day it's due; none for "as needed".
  times_per_day smallint check (times_per_day between 1 and 4),
  -- Weekdays it's due on, 0 = Sunday; only for specific_days.
  days smallint[],
  timing medication_timing,
  start_date date not null,
  end_date date,
  added_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  stopped_at timestamptz,
  stopped_by uuid references auth.users (id) on delete set null,
  stop_reason text,
  constraint medications_dates check (end_date is null or end_date >= start_date),
  constraint medications_schedule check ((frequency = 'as_needed') = (times_per_day is null)),
  constraint medications_days check ((frequency = 'specific_days') = (days is not null))
);
create index medications_subject_idx on medications (patient_id, family_member_id);
create index medications_organisation_idx on medications (organisation_id);

-- One row per dose taken: the day it was due (clinic-local) and which of
-- that day's doses. A dose not here wasn't checked off.
create table medication_doses (
  medication_id uuid not null references medications (id) on delete cascade,
  due_on date not null,
  slot smallint not null check (slot between 1 and 4),
  taken_at timestamptz not null default now(),
  recorded_by uuid references auth.users (id) on delete set null,
  primary key (medication_id, due_on, slot)
);

-- Only the API reads or writes these.
alter table medications enable row level security;
alter table medication_doses enable row level security;
