-- What a clinic needs to know about a patient at a glance (the plan's
-- patients list and record header):
--
--   MRN            CC-10421: one CareConnect number per person, account
--                  holders and family members alike (children are patients
--                  too), from one sequence so the two never clash.
--   CNIC / B-Form  the 13-digit national identity number. Children have a
--                  B-Form, which uses the same format; the screens call it
--                  B-Form for under-18s.
--   acuity         high / medium / low, set by clinical staff.
--   status         new / current / discharged. Not stored: new until the
--                  first visit at the practice, then current; discharged
--                  from discharged_at until they visit again.
--   primary doctor one of the practice's doctors.
--
-- Acuity, discharge and primary doctor belong to the practice (the
-- organisation), not one branch, so a patient seen at two branches has one
-- primary doctor there. A missing practice_patients row means none set.

create sequence patient_mrn_seq start 10001;

alter table patients add column mrn text;
alter table family_members add column mrn text;

-- Existing people, oldest first, numbered once across both tables.
create temporary table mrn_backfill as
select kind, id, 'CC-' || nextval('patient_mrn_seq') as mrn
from (
  select 'p' as kind, id, created_at from patients
  union all
  select 'f', id, created_at from family_members
  order by created_at, id
) everyone;
update patients p set mrn = b.mrn from mrn_backfill b where b.kind = 'p' and b.id = p.id;
update family_members f set mrn = b.mrn from mrn_backfill b where b.kind = 'f' and b.id = f.id;
drop table mrn_backfill;

alter table patients
  alter column mrn set default 'CC-' || nextval('patient_mrn_seq'),
  alter column mrn set not null,
  add constraint patients_mrn_unique unique (mrn);
alter table family_members
  alter column mrn set default 'CC-' || nextval('patient_mrn_seq'),
  alter column mrn set not null,
  add constraint family_members_mrn_unique unique (mrn);

alter table patients add column national_id text;
alter table family_members add column national_id text;
alter table patients
  add constraint patients_national_id_format check (national_id ~ '^\d{5}-\d{7}-\d$');
alter table family_members
  add constraint family_members_national_id_format check (national_id ~ '^\d{5}-\d{7}-\d$');
-- Not unique: the same person can be a family member on one account and
-- an account holder of their own. Indexed for search and duplicate checks.
create index patients_national_id_idx on patients (national_id);
create index family_members_national_id_idx on family_members (national_id);

create type patient_acuity as enum ('high', 'medium', 'low');

create table practice_patients (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  patient_id uuid not null references patients (id) on delete cascade,
  -- Null for the account holder themself.
  family_member_id uuid references family_members (id) on delete cascade,
  acuity patient_acuity,
  primary_doctor_id uuid references practitioners (id) on delete set null,
  discharged_at timestamptz,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint practice_patients_subject_unique
    unique nulls not distinct (organisation_id, patient_id, family_member_id)
);
create index practice_patients_primary_doctor_idx on practice_patients (primary_doctor_id);

-- Only the API reads or writes these.
alter table practice_patients enable row level security;
