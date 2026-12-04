-- The patients list from the plan: payer and city to filter on, patients a
-- clinic registers itself (before any visit), and staff favourites.

-- Who pays: self-pay, the government's Sehat Card, or an insurer.
create type patient_payer as enum (
  'self_pay', 'sehat_card', 'state_life', 'jubilee', 'efu', 'adamjee', 'other'
);
alter table patients
  add column payer patient_payer,
  -- The household's city; family members live with their account holder.
  add column city text;
alter table family_members add column payer patient_payer;

-- A patient the clinic added (Patients -> Add patient) is the practice's
-- patient from then on, at the branch that added them, visit or not.
alter table practice_patients
  add column registered_branch_id uuid references branches (id) on delete set null,
  add column registered_by uuid references auth.users (id) on delete set null,
  add column registered_at timestamptz;
create index practice_patients_registered_branch_idx
  on practice_patients (registered_branch_id) where registered_branch_id is not null;

-- A staff member's starred patients, per practice.
create table staff_patient_favorites (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  organisation_id uuid not null references organisations (id) on delete cascade,
  patient_id uuid not null references patients (id) on delete cascade,
  family_member_id uuid references family_members (id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint staff_patient_favorites_unique
    unique nulls not distinct (user_id, organisation_id, patient_id, family_member_id)
);

-- Only the API reads or writes these.
alter table staff_patient_favorites enable row level security;
