-- A signed note also stays with its visit, patient and doctor. And notes are
-- only written through the API, which checks and audits each change.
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

drop policy "clinical_notes_insert_own" on clinical_notes;
drop policy "clinical_notes_update_own" on clinical_notes;