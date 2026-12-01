-- The owner's audit trail screen, and a second sign-in step for staff on
-- new devices.
--
-- Audit trail: each entry now says where it came from (the device's user
-- agent and IP, as the web app reports them), and the screen reads one
-- branch's entries newest first.
--
-- Second step: when an organisation switches it on, its staff need an
-- authenticator-app code (TOTP, RFC 6238) on any device they haven't
-- verified in the last 30 days. A verified device gets a random token in a
-- cookie; only its hash is stored here. Off by default: switching it on
-- sends every staff member to set up an authenticator.
--
-- The API checks the codes itself rather than through Supabase's MFA:
-- Supabase names the authenticator entry after the account's email, and
-- staff sign in by phone with no email, so its set-up fails for them.

alter table audit_log
  add column ip_address text,
  add column user_agent text;

create index audit_log_branch_time_idx on audit_log (branch_id, created_at desc);

alter table organisation_settings
  add column require_second_step boolean not null default false;

create table trusted_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  token_hash text not null unique,
  user_agent text,
  ip_address text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at timestamptz not null
);
create index trusted_devices_user_idx on trusted_devices (user_id);

-- Only the API reads or writes these.
alter table trusted_devices enable row level security;

-- Each staff member's authenticator. Unconfirmed until they enter their
-- first code. last_used_step stops a code being used twice; failed
-- attempts lock it for a while (a 6-digit code can't be guessed in 5 tries).
create table staff_authenticators (
  user_id uuid primary key references auth.users (id) on delete cascade,
  secret text not null,
  confirmed_at timestamptz,
  last_used_step bigint,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);

alter table staff_authenticators enable row level security;
