-- Tasks: something for one member of a branch's staff to do by a day, with
-- a priority, about a patient or not. Seen by whoever has to do it, whoever
-- gave it and the owner, and on the patient's record.

create table tasks (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references branches (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  details text check (char_length(details) between 1 and 1000),
  priority text not null check (priority in ('high', 'medium', 'low')),
  -- A day in Pakistan.
  due_on date not null,
  -- Null once their account is deleted: the owner gives it to someone else.
  assigned_to uuid references auth.users (id) on delete set null,
  patient_id uuid references patients (id) on delete cascade,
  family_member_id uuid references family_members (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  done_at timestamptz,
  done_by uuid references auth.users (id) on delete set null,
  check (family_member_id is null or patient_id is not null)
);
create index tasks_assignee_idx on tasks (branch_id, assigned_to);
create index tasks_creator_idx on tasks (branch_id, created_by);
create index tasks_patient_idx on tasks (patient_id) where patient_id is not null;

-- Only the API reads or writes it.
alter table tasks enable row level security;

-- Given, changed or done: the branch's open pages reload (0038).
create trigger tasks_queue_signal
  after insert or update or delete on public.tasks
  for each row execute function public.signal_queue_change();
