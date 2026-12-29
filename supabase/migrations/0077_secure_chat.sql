-- Secure chat between a patient and a clinic (apps/api modules/chat).
--
-- A conversation is about one person: the account holder, or a family
-- member on their account (the account holder writing as their caregiver).
-- It starts as the patient's request; the clinic accepts or declines it,
-- and can close and reopen it.
--
-- What people write is encrypted by the API before it is saved (AES-256-GCM,
-- CHAT_ENCRYPTION_KEYS): message text and file names here, file contents in
-- the private "chat-files" bucket. The database and storage only ever hold
-- ciphertext, so neither a database dump nor the bucket shows a word.
--
-- Live updates: a data-free "changed" signal on private Realtime channels,
-- as for the queue (0038). Browsers then ask the API for what's new.

create table chat_threads (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references branches (id) on delete cascade,
  -- The account holder: who writes on the patient's side.
  patient_id uuid not null references patients (id) on delete cascade,
  -- Set when it's about a family member (written by their caregiver).
  family_member_id uuid references family_members (id) on delete set null,
  -- The doctor it's addressed to, if any; the clinic's inbox sees it either way.
  practitioner_id uuid references practitioners (id) on delete set null,
  status text not null default 'requested'
    check (status in ('requested', 'open', 'declined', 'closed')),
  created_at timestamptz not null default now(),
  last_message_id bigint,
  last_message_at timestamptz not null default now(),
  -- The newest message each side has read (0: none).
  patient_read_id bigint not null default 0,
  clinic_read_id bigint not null default 0
);
create index chat_threads_branch_idx on chat_threads (branch_id, last_message_at desc);
create index chat_threads_patient_idx on chat_threads (patient_id, last_message_at desc);
-- One live conversation per person, clinic and doctor: a second "new
-- conversation" goes to the one already there.
create unique index chat_threads_one_active on chat_threads (
  branch_id,
  patient_id,
  coalesce(family_member_id, '00000000-0000-0000-0000-000000000000'::uuid),
  coalesce(practitioner_id, '00000000-0000-0000-0000-000000000000'::uuid)
) where status in ('requested', 'open');
alter table chat_threads enable row level security;

create table chat_messages (
  id bigint generated always as identity primary key,
  thread_id uuid not null references chat_threads (id) on delete cascade,
  kind text not null default 'message'
    check (kind in ('message', 'accepted', 'declined', 'closed', 'reopened')),
  sender_role text not null check (sender_role in ('patient', 'staff')),
  sender_user_id uuid references auth.users (id) on delete set null,
  -- As it was when sent: staff come and go, names change.
  sender_name text not null,
  -- "<key id>.<iv>.<tag>.<ciphertext>" (base64url), bound to the thread.
  body_enc text,
  -- An attachment: ciphertext in chat-files at file_path, its own iv and tag
  -- in file_enc, its name encrypted like the text.
  file_path text,
  file_enc text,
  file_name_enc text,
  file_mime text check (file_mime in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  file_size integer check (file_size > 0),
  created_at timestamptz not null default now(),
  check (kind <> 'message' or body_enc is not null or file_path is not null),
  check ((file_path is null) = (file_enc is null)
    and (file_path is null) = (file_name_enc is null)
    and (file_path is null) = (file_mime is null)
    and (file_path is null) = (file_size is null))
);
create index chat_messages_thread_idx on chat_messages (thread_id, id);
alter table chat_messages enable row level security;

-- Ciphertext only, so no content type to check; the API checks the real
-- file (up to 4 MB, CHAT_FILE_MAX_BYTES) before encrypting it.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-files', 'chat-files', false, 5242880, null)
on conflict (id) do nothing;

-- Staff who may use the inbox: messagePatients within their role's ceiling
-- (packages/shared-types ROLE_PERMISSION_CEILING) and not taken away.
create or replace function public.can_message_patients_at(branch uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.branch_staff s
    where s.user_id = auth.uid()
      and s.branch_id = branch
      and s.status = 'active'
      and s.role in ('owner', 'doctor', 'junior_doctor', 'nurse', 'receptionist')
      and not ('messagePatients' = any (s.revoked_permissions))
  );
$$;
revoke all on function public.can_message_patients_at(uuid) from public;
grant execute on function public.can_message_patients_at(uuid) to authenticated;

-- Who may listen on a chat channel:
--   chats:<user>        a patient's own list
--   chat-inbox:<branch> the clinic's inbox
--   chat:<thread>       one conversation: its patient, or the inbox's staff
--                       (a junior doctor only for patients assigned to them)
create or replace function public.can_watch_chat(topic text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select case
    when topic = 'chats:' || auth.uid()::text then true
    when topic like 'chat-inbox:%' then
      public.can_message_patients_at(nullif(substring(topic from 12), '')::uuid)
    when topic ~ '^chat:[0-9a-f-]{36}$' then exists (
      select 1 from public.chat_threads t
      where t.id = substring(topic from 6)::uuid
        and (
          t.patient_id = auth.uid()
          or (
            public.can_message_patients_at(t.branch_id)
            and (
              not exists (
                select 1 from public.branch_staff s
                where s.user_id = auth.uid() and s.branch_id = t.branch_id
                  and s.status = 'active' and s.role = 'junior_doctor'
              )
              or exists (
                select 1 from public.patient_assignments a
                where a.branch_id = t.branch_id
                  and a.junior_doctor_user_id = auth.uid()
                  and a.patient_id = t.patient_id
                  and a.family_member_id is not distinct from t.family_member_id
              )
            )
          )
        )
    )
    else false
  end;
$$;
revoke all on function public.can_watch_chat(text) from public;
grant execute on function public.can_watch_chat(text) to authenticated;

-- Listening only: browsers can't send on these channels.
create policy "chat participants receive chat signals"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and public.can_watch_chat(realtime.topic())
  );

-- Every new message updates its conversation (last message), as do
-- accepting, declining, closing and reading it: one trigger there tells the
-- conversation, the clinic's inbox and the patient's list. Sent once the
-- transaction commits, so a rolled-back write reaches nobody.
create or replace function public.signal_chat_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform realtime.send('{}'::jsonb, 'changed', 'chat:' || new.id::text, true);
  perform realtime.send('{}'::jsonb, 'changed', 'chat-inbox:' || new.branch_id::text, true);
  perform realtime.send('{}'::jsonb, 'changed', 'chats:' || new.patient_id::text, true);
  return null;
end;
$$;

create trigger chat_threads_signal
  after update on public.chat_threads
  for each row execute function public.signal_chat_change();
