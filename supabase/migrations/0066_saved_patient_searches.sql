-- Searches on the Patients page that a staff member keeps under a name, at
-- one branch. Only their own; the filters are what the page puts in its
-- address (validated by patientListQuerySchema).

create table saved_patient_searches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  branch_id uuid not null references branches (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  query jsonb not null check (jsonb_typeof(query) = 'object'),
  created_at timestamptz not null default now()
);
create index saved_patient_searches_user_idx on saved_patient_searches (user_id, branch_id);

-- Only the API reads or writes it.
alter table saved_patient_searches enable row level security;
