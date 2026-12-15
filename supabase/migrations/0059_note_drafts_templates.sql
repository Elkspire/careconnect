-- Visit notes: history chips, templates, and drafts that save themselves
-- until a doctor signs. A signed note can't be changed, and only a signed
-- note is shown to the patient.

alter table clinical_notes
  -- History of present illness, as picked: {symptoms: [], onset, timing: []}
  -- (VISIT_SYMPTOM etc. in @careconnect/shared-types).
  add column history jsonb not null default '{"symptoms": [], "onset": null, "timing": []}',
  -- Goes up with each change to the note itself, so one person's autosave
  -- can't overwrite another's.
  add column revision integer not null default 1,
  add column signed_at timestamptz,
  -- Null on a signed note: from before signing, or their account was deleted.
  add column signed_by uuid references auth.users (id) on delete set null;

-- Patients could read every note as soon as it was saved, so those count as
-- signed, by nobody. Except at a visit going on now: it's still being written.
update clinical_notes n
set signed_at = n.updated_at
from appointments a
where a.id = n.appointment_id
  and not (a.status = 'checked_in' and a.scheduled_start > now() - interval '1 day');

-- In the database too: a doctor's own session can update their notes
-- through RLS (0001). The prescription columns stay open, for the co-sign.
create or replace function public.keep_signed_note()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.signed_at is not null and (
    new.notes is distinct from old.notes
    or new.diagnosis is distinct from old.diagnosis
    or new.history is distinct from old.history
    or new.revision is distinct from old.revision
    or new.signed_at is distinct from old.signed_at
    -- Only a deleted account clears it.
    or (new.signed_by is distinct from old.signed_by and new.signed_by is not null)
  ) then
    raise exception 'A signed note can''t be changed'
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

create trigger clinical_notes_keep_signed
  before update on clinical_notes
  for each row execute function public.keep_signed_note();

-- Ready-made notes, shared by everyone in the practice who writes them.
create table note_templates (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  notes text not null default '' check (char_length(notes) <= 10000),
  diagnosis text check (char_length(diagnosis) <= 2000),
  history jsonb not null default '{"symptoms": [], "onset": null, "timing": []}',
  -- They and the owner can change or delete it.
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index note_templates_name_unique on note_templates (organisation_id, lower(name));

-- Only the API reads or writes these.
alter table note_templates enable row level security;
