-- AI notes (0082), branch by branch and counted.
--
-- Each branch's owner turns drafting on; it starts off. Every attempt is
-- counted for them: what wrote it, how it went (drafted, failed, timed
-- out, or the doctor wrote it by hand instead), how long it took and how
-- many characters went in and came out. Counts only, never the text.

alter table branches add column ai_notes_enabled boolean not null default false;

create table soap_draft_usage (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references branches(id) on delete cascade,
  -- Kept (as null) when the visit goes, so the counts stay right.
  appointment_id uuid references appointments(id) on delete set null,
  requested_by uuid references auth.users(id) on delete set null,
  -- 'local', a provider's name, or 'manual'.
  drafter text not null,
  outcome text not null check (outcome in ('drafted', 'failed', 'timed_out', 'manual')),
  duration_ms integer not null check (duration_ms >= 0),
  input_chars integer not null check (input_chars >= 0),
  output_chars integer not null check (output_chars >= 0),
  created_at timestamptz not null default now()
);

create index soap_draft_usage_branch_idx on soap_draft_usage (branch_id, created_at desc);

alter table soap_draft_usage enable row level security;
