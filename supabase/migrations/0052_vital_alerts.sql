-- High-acuity alerts: a pre-consult reading outside the patient's targets
-- (or the usual ranges, apps/api/src/modules/clinic/vital-alerts.ts) raises
-- one, shown on the Today page until a clinician acknowledges it. One per
-- visit: saving the vitals again updates it, and clears it if nothing is
-- out of range any more.

create table vital_alerts (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  branch_id uuid not null references branches (id) on delete cascade,
  appointment_id uuid not null unique references appointments (id) on delete cascade,
  -- The record it shows on: the visit's person, or the one they were merged into.
  patient_id uuid not null references patients (id) on delete cascade,
  family_member_id uuid references family_members (id) on delete cascade,
  -- What was out of range: [{ "measure": "spo2", "value": 89, "flag": "low" }].
  readings jsonb not null,
  raised_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  acknowledged_by uuid references auth.users (id) on delete set null
);
create index vital_alerts_open_idx on vital_alerts (branch_id) where acknowledged_at is null;

-- Only the API reads or writes it.
alter table vital_alerts enable row level security;

-- Raised or acknowledged: the branch's Today page reloads (0038).
create trigger vital_alerts_queue_signal
  after insert or update or delete on public.vital_alerts
  for each row execute function public.signal_queue_change();
