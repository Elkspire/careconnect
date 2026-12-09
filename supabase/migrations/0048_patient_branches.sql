-- A practice's patient can be added at more than one of its branches. The
-- single practice_patients.registered_branch_id (0035) allowed one, so adding
-- them at a second would have taken them off the first one's list. It now
-- only says where they were first registered.

create table practice_patient_branches (
  practice_patient_id uuid not null references practice_patients (id) on delete cascade,
  branch_id uuid not null references branches (id) on delete cascade,
  added_by uuid references auth.users (id) on delete set null,
  added_at timestamptz not null default now(),
  primary key (practice_patient_id, branch_id)
);
create index practice_patient_branches_branch_idx on practice_patient_branches (branch_id);

-- Only the API reads or writes these.
alter table practice_patient_branches enable row level security;

insert into practice_patient_branches (practice_patient_id, branch_id, added_by, added_at)
select id, registered_branch_id, registered_by, coalesce(registered_at, now())
from practice_patients
where registered_branch_id is not null;
