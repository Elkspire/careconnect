-- The front desk's lock screen (the plan's "Screen locked: enter your
-- 4-digit PIN"). A staff member locks their screen (or it locks itself
-- after 10 idle minutes, Security settings); while locked, the API refuses
-- that sign-in session's clinic requests until the person's PIN is entered.
-- Five wrong PINs end the session.
--
-- The lock belongs to the sign-in session (auth.sessions), not the person:
-- locking the front desk PC doesn't lock their phone.

-- Each staff member's PIN, hashed (scrypt, salted). Never the PIN itself.
create table staff_pins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  pin_hash text not null,
  updated_at timestamptz not null default now()
);

create table session_locks (
  -- auth.sessions.id; no FK, as auth.sessions rows come and go with sign-ins.
  session_id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  locked_at timestamptz not null default now(),
  failed_attempts integer not null default 0
);
create index session_locks_user_idx on session_locks (user_id);

-- Only the API reads or writes these.
alter table staff_pins enable row level security;
alter table session_locks enable row level security;
