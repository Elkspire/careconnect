-- 1. Co-sign queue: the owner can send a prescription back instead of
--    co-signing it. It keeps waiting (the patient still can't see it) until
--    the prescriber changes it, or the owner co-signs it after all.

alter table clinical_notes
  add column prescription_returned_at timestamptz,
  add column prescription_returned_by uuid references auth.users (id) on delete set null,
  add column prescription_return_reason text
    check (char_length(prescription_return_reason) between 1 and 500),
  add constraint clinical_notes_returned_while_waiting
    check (prescription_returned_at is null or prescription_awaiting_cosign);

-- Written, sent back or co-signed: the branch's open pages reload (0038).
create or replace function public.signal_cosign_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  branch uuid;
begin
  select a.branch_id into branch from public.appointments a where a.id = new.appointment_id;
  if branch is not null then
    perform realtime.send(jsonb_build_object('source', 'cosign'), 'changed', 'queue:' || branch::text, true);
  end if;
  return null;
end;
$$;
create trigger clinical_notes_cosign_signal
  after update on public.clinical_notes
  for each row
  when (
    (old.prescription_awaiting_cosign or new.prescription_awaiting_cosign)
    and (
      old.prescription_awaiting_cosign is distinct from new.prescription_awaiting_cosign
      or old.prescription_returned_at is distinct from new.prescription_returned_at
      or old.updated_at is distinct from new.updated_at
    )
  )
  execute function public.signal_cosign_change();

-- 2. Visit summaries sent to the patient: what the doctor adds to the signed
--    note and its prescription, which are read from the visit itself.

create table visit_summaries (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid not null unique references appointments (id) on delete cascade,
  advice text check (char_length(advice) between 1 and 1000),
  follow_up_on date,
  -- The link in the SMS and WhatsApp messages, for patients with no sign-in.
  token text not null unique,
  expires_at timestamptz not null,
  -- Wrong years of birth given at the link; it locks after a few.
  failed_attempts smallint not null default 0,
  -- How each channel's last message went: { "sms": { "status", "error", "at" } }.
  deliveries jsonb not null default '{}',
  sent_by uuid references auth.users (id) on delete set null,
  sent_at timestamptz not null default now(),
  -- When the patient first opened it.
  opened_at timestamptz
);
-- Only the API reads or writes it.
alter table visit_summaries enable row level security;

-- Patients a clinic registered without a sign-in get messages too.
alter table notification_log alter column recipient_user_id drop not null;

-- 3. Alert rules: the practice's own, beside the patients' targets and the
--    usual ranges (0052), which the owner can now switch off.

alter table organisation_settings
  add column alert_outside_range boolean not null default true;

create table alert_rules (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  kind text not null check (kind in ('reading', 'weight_gain', 'missed_doses')),
  -- reading: a measure above or below the threshold, this many checks in a row.
  measure text,
  direction text check (direction in ('above', 'below')),
  checks smallint check (checks between 1 and 3),
  adults_only boolean,
  -- reading: the limit. weight_gain: kilograms.
  threshold numeric(6, 2),
  -- weight_gain: within this many days. missed_doses: this many due days in a row.
  days smallint check (days between 1 and 30),
  enabled boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  check (case kind
    when 'reading' then num_nonnulls(measure, direction, checks, adults_only, threshold) = 5
    when 'weight_gain' then num_nonnulls(threshold, days) = 2
    else days is not null
  end)
);
create index alert_rules_organisation_idx on alert_rules (organisation_id);
alter table alert_rules enable row level security;

alter table vital_alerts
  -- The rules that were met, as they stood then.
  add column rule_hits jsonb not null default '[]',
  add column acknowledge_note text check (char_length(acknowledge_note) between 1 and 500),
  -- An alert is about a visit's vitals, or a medicine not being taken.
  alter column appointment_id drop not null,
  add column medication_id uuid references medications (id) on delete cascade,
  add column missed_since date,
  add constraint vital_alerts_one_source check (
    num_nonnulls(appointment_id, medication_id) = 1
    and (medication_id is null) = (missed_since is null)
  ),
  -- One for each spell without the medicine.
  add constraint vital_alerts_missed_once unique (medication_id, missed_since);
