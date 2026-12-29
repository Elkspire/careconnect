-- Live transcript of a video or audio call (Urdu or English captions), kept
-- with the visit. Like recording (0075), only once everyone in the call has
-- agreed: the doctor asks, the patient and each caregiver answer, and anyone
-- can stop it. Each person's own browser turns their speech into text
-- (the browser's speech service); the API stores each line encrypted
-- (CHAT_ENCRYPTION_KEYS, the transcript as associated data).

create table call_transcripts (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid not null references appointments(id) on delete cascade,
  clinic_id uuid not null references branches(id) on delete cascade,
  asked_by uuid references auth.users(id) on delete set null,
  status text not null default 'asking'
    check (status in ('asking', 'declined', 'cancelled', 'live', 'ended')),
  asked_at timestamptz not null default now(),
  started_at timestamptz,
  stopped_at timestamptz,
  -- Who stopped it: a user id, or guest:<call_guests.id>.
  stopped_by text
);

create index call_transcripts_appointment_idx on call_transcripts (appointment_id);

alter table call_transcripts enable row level security;

create table call_transcript_consents (
  transcript_id uuid not null references call_transcripts(id) on delete cascade,
  -- Who in the call: the patient's user id, or guest:<call_guests.id>.
  identity text not null,
  person_name text not null,
  role text not null check (role in ('patient', 'caregiver')),
  -- Null until they answer.
  allowed boolean,
  answered_at timestamptz,
  primary key (transcript_id, identity)
);

alter table call_transcript_consents enable row level security;

create table call_transcript_lines (
  id uuid primary key default gen_random_uuid(),
  transcript_id uuid not null references call_transcripts(id) on delete cascade,
  -- The speaking browser's own id for the line: a retry is kept once.
  client_id uuid not null,
  speaker_identity text not null,
  speaker_name text not null,
  speaker_role text not null check (speaker_role in ('doctor', 'patient', 'caregiver')),
  lang text not null check (lang in ('ur', 'en')),
  -- Encrypted envelopes; a translation only once a provider is set up.
  text_sealed text not null,
  translation_sealed text,
  translation_lang text check (translation_lang in ('ur', 'en')),
  spoken_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (transcript_id, speaker_identity, client_id)
);

create index call_transcript_lines_transcript_idx on call_transcript_lines (transcript_id, spoken_at);

alter table call_transcript_lines enable row level security;
