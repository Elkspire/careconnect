-- A drafted visit note in SOAP form (subjective, objective, assessment,
-- plan), written from the visit's saved call transcript and the patient's
-- pre-visit answers, for the doctor to change and accept into their note.
--
-- One per visit: drafting again replaces it (with a new id). The sections
-- are kept encrypted with the transcript's keys (CHAT_ENCRYPTION_KEYS),
-- the draft's id as associated data. Once accepted they are what the
-- doctor accepted, and who and when is kept with them. The note itself is
-- still the doctor's to sign.

create table soap_drafts (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid not null unique references appointments(id) on delete cascade,
  -- What wrote it: 'local' (the built-in outline) or a provider's name.
  drafter text not null,
  sections_sealed text not null,
  -- How many transcript lines it was drafted from.
  line_count integer not null check (line_count >= 0),
  generated_by uuid references auth.users(id) on delete set null,
  generated_at timestamptz not null default now(),
  accepted_by uuid references auth.users(id) on delete set null,
  accepted_at timestamptz
);

alter table soap_drafts enable row level security;
