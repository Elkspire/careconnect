-- More in a visit's call: caregivers who join by a text-message link,
-- recordings that only start once everyone in the call has agreed, and a
-- note of the call itself (when it connected, when the doctor ended it).

-- The sandbox's messages can now go to one person: with caregivers there
-- are more than two people in the room. "end" is the doctor ending the call
-- for everyone; "removed" tells a caregiver they've been taken out of it.
alter table video_signals add column recipient text;
alter table video_signals drop constraint video_signals_kind_check;
alter table video_signals add constraint video_signals_kind_check
  check (kind in ('hello', 'here', 'offer', 'answer', 'ice', 'bye', 'end', 'removed'));

-- Someone the patient or the doctor invited into the call by SMS: a family
-- member who looks after the patient, say. The link works while the call
-- is open and until they're removed; they never sign in.
create table call_guests (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid not null references appointments(id) on delete cascade,
  full_name text not null,
  phone text not null,
  token text not null unique,
  invited_by uuid references auth.users(id) on delete set null,
  invited_by_role text not null check (invited_by_role in ('doctor', 'patient')),
  -- How the text message went: { status, error?, at }.
  delivery jsonb,
  created_at timestamptz not null default now(),
  joined_at timestamptz,
  removed_at timestamptz
);

create index call_guests_appointment_idx on call_guests (appointment_id);

alter table call_guests enable row level security;

-- The call itself. A call that connected isn't a no-show, though nobody
-- checked the patient in at a desk.
create table video_calls (
  appointment_id uuid primary key references appointments(id) on delete cascade,
  connected_at timestamptz,
  ended_at timestamptz,
  ended_by uuid references auth.users(id) on delete set null
);

alter table video_calls enable row level security;

-- A recording of a call's sound. The doctor asks; it only starts once the
-- patient and every caregiver in the call have said yes (one row each in
-- call_recording_consents). Anyone can stop it. The file goes straight
-- from the doctor's browser to the call-recordings bucket.
create table call_recordings (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid not null references appointments(id) on delete cascade,
  clinic_id uuid not null references branches(id) on delete cascade,
  asked_by uuid references auth.users(id) on delete set null,
  status text not null default 'asking'
    check (status in ('asking', 'declined', 'cancelled', 'recording', 'saved')),
  asked_at timestamptz not null default now(),
  started_at timestamptz,
  stopped_at timestamptz,
  file_path text,
  mime_type text,
  size_bytes bigint,
  duration_seconds integer
);

create index call_recordings_appointment_idx on call_recordings (appointment_id);

alter table call_recordings enable row level security;

create table call_recording_consents (
  recording_id uuid not null references call_recordings(id) on delete cascade,
  -- Who in the call: the patient's user id, or guest:<call_guests.id>.
  identity text not null,
  person_name text not null,
  role text not null check (role in ('patient', 'caregiver')),
  -- Null until they answer.
  allowed boolean,
  answered_at timestamptz,
  -- They stopped it after saying yes.
  withdrawn_at timestamptz,
  primary key (recording_id, identity)
);

alter table call_recording_consents enable row level security;

-- Private: the API hands out short-lived links to play a recording, and to
-- upload one.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'call-recordings',
  'call-recordings',
  false,
  52428800,
  array['audio/webm', 'audio/ogg', 'audio/mp4']
)
on conflict (id) do nothing;
