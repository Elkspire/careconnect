-- Duplicate patients, per practice.
--
-- A possible duplicate is two people the practice has seen with the same
-- CNIC / B-Form, or the same mobile and date of birth (worked out by the
-- API, not stored). Staff either merge them or say they're different
-- people.
--
-- Merging only links them inside the practice: the clinic shows one
-- record, with both histories. Nothing moves between the patients' own
-- accounts (each is the patient's), and a merge can be undone. Each side
-- of a merge or dismissal is a patient, or one of their family members
-- (family_member_id set).

create table practice_patient_merges (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  kept_patient_id uuid not null references patients (id) on delete cascade,
  kept_family_member_id uuid references family_members (id) on delete cascade,
  merged_patient_id uuid not null references patients (id) on delete cascade,
  merged_family_member_id uuid references family_members (id) on delete cascade,
  merged_by uuid references auth.users (id) on delete set null,
  merged_at timestamptz not null default now(),
  undone_by uuid references auth.users (id) on delete set null,
  undone_at timestamptz
);
-- A record is merged into at most one other at a time.
create unique index practice_patient_merges_active_merged
  on practice_patient_merges (organisation_id, merged_patient_id, coalesce(merged_family_member_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where undone_at is null;
create index practice_patient_merges_org_idx on practice_patient_merges (organisation_id) where undone_at is null;

-- "These are different people": the pair isn't flagged again. Each side is
-- written patientId:familyMemberId (empty for the account holder), and
-- subject_a sorts before subject_b, so a pair has one row.
create table practice_duplicate_dismissals (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  subject_a text not null,
  subject_b text not null,
  dismissed_by uuid references auth.users (id) on delete set null,
  dismissed_at timestamptz not null default now(),
  constraint practice_duplicate_dismissals_ordered check (subject_a < subject_b),
  constraint practice_duplicate_dismissals_unique unique (organisation_id, subject_a, subject_b)
);

-- Only the API reads or writes these.
alter table practice_patient_merges enable row level security;
alter table practice_duplicate_dismissals enable row level security;
