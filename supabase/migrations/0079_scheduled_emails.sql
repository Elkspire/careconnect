-- Emails a clinic writes to its patients, now or at a set time, which can be
-- cancelled until they go. Numbered 0079: 0077 (secure chat) and 0078
-- (refill last day) are on branches not merged yet.
--
-- The message itself is here; each recipient's copy is a queued
-- notification_log row (email, and in-app for those who can sign in), sent
-- by the release job (GET /internal/cron/notifications) once send_after
-- passes. Cancelling marks the rows still waiting 'cancelled'.

alter type notification_status add value if not exists 'cancelled';

create table scheduled_emails (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references branches (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  -- As signed: "Dr. Ayesha Khan". Kept as it was when written.
  sender_name text not null,
  subject text not null check (char_length(subject) between 1 and 120),
  body text not null check (char_length(body) between 1 and 3000),
  send_at timestamptz not null,
  recipient_count integer not null check (recipient_count between 1 and 100),
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create index scheduled_emails_branch_idx on scheduled_emails (branch_id, send_at desc);

-- Only the API reads and writes it.
alter table scheduled_emails enable row level security;

alter table notification_log
  add column scheduled_email_id uuid references scheduled_emails (id) on delete cascade;

create index notification_log_scheduled_email_idx
  on notification_log (scheduled_email_id)
  where scheduled_email_id is not null;
