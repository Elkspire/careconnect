-- Two owner controls from the plan's Team & access screens.
--
-- 1. Co-sign: a prescription written by someone without "Sign without
--    co-sign" (junior doctors by default) waits for the owner before the
--    patient can see it. The state lives on the visit's note, since a
--    prescription is the note's whole set of items (see 0013).
--
-- 2. Security settings, one row per organisation. A missing row means the
--    plan's defaults (everything on), so existing organisations need no rows.
--    Kept out of `organisations` because that table is readable by anyone.

alter table clinical_notes
  -- Who saved the current prescription; null on notes from before this.
  add column prescribed_by uuid references auth.users (id) on delete set null,
  add column prescription_awaiting_cosign boolean not null default false,
  add column prescription_cosigned_by uuid references auth.users (id) on delete set null,
  add column prescription_cosigned_at timestamptz;

create index clinical_notes_awaiting_cosign_idx
  on clinical_notes (appointment_id) where prescription_awaiting_cosign;

-- A patient reads their own prescription only once it has gone out.
drop policy "prescription_items_patient_read_own" on prescription_items;
create policy "prescription_items_patient_read_own"
  on prescription_items for select
  using (
    exists (
      select 1 from clinical_notes cn
      where cn.id = prescription_items.clinical_note_id
        and cn.patient_id = auth.uid()
        and not cn.prescription_awaiting_cosign
    )
  );

create table organisation_settings (
  organisation_id uuid primary key references organisations (id) on delete cascade,
  -- Patient phone numbers (and CNICs, once stored) show in full only to
  -- the owner, doctors and junior doctors.
  mask_patient_identifiers boolean not null default true,
  -- Staff are signed out after 10 minutes without activity.
  auto_lock_idle boolean not null default true,
  -- Ask the patient before a video consult is recorded.
  recording_consent_prompt boolean not null default true,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table organisation_settings enable row level security;
create policy organisation_settings_owner on organisation_settings for all
  using (exists (
    select 1 from organisations o
    where o.id = organisation_settings.organisation_id
      and o.owner_practitioner_id = auth.uid()
  ))
  with check (exists (
    select 1 from organisations o
    where o.id = organisation_settings.organisation_id
      and o.owner_practitioner_id = auth.uid()
  ));
