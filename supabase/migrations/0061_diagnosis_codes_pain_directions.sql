-- Visit notes: diagnosis codes (ICD-10) and a pain map. Prescriptions:
-- directions in Urdu, as the prescriber approved them.

alter table clinical_notes
  -- [{code, title}], the title as it was when picked.
  add column diagnosis_codes jsonb not null default '[]'
    check (jsonb_typeof(diagnosis_codes) = 'array'),
  -- [{site, score, types: [], note}] (PAIN_SITE etc. in @careconnect/shared-types).
  add column pain_points jsonb not null default '[]'
    check (jsonb_typeof(pain_points) = 'array');

alter table note_templates
  add column diagnosis_codes jsonb not null default '[]'
    check (jsonb_typeof(diagnosis_codes) = 'array');

alter table prescription_items
  add column directions_ur text check (char_length(directions_ur) <= 300);

-- As 0060, and the two new parts of the note are locked with the rest.
create or replace function public.keep_signed_note()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.signed_at is not null and (
    new.appointment_id is distinct from old.appointment_id
    or new.patient_id is distinct from old.patient_id
    or new.practitioner_id is distinct from old.practitioner_id
    or new.notes is distinct from old.notes
    or new.diagnosis is distinct from old.diagnosis
    or new.diagnosis_codes is distinct from old.diagnosis_codes
    or new.history is distinct from old.history
    or new.pain_points is distinct from old.pain_points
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
