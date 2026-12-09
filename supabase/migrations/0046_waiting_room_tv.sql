-- The waiting-room TV: a page that shows each doctor's current and next
-- tokens, opened on the clinic's TV from a private link rather than a staff
-- sign-in (anyone can walk up to that screen). The link carries a random
-- key; a new key stops the old link. It only ever leads to tokens, doctors'
-- names and their status: no patient details.

create table branch_tv_links (
  branch_id uuid primary key references branches (id) on delete cascade,
  access_key uuid not null unique default gen_random_uuid(),
  created_at timestamptz not null default now()
);
-- Only the API reads or writes these. Not a column on branches, which
-- anyone can read.
alter table branch_tv_links enable row level security;

-- The TV listens on its own channel, "tv:<key>": knowing the key is the
-- permission, signed in or not.
create or replace function public.can_watch_tv(topic text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.branch_tv_links l
    where topic = 'tv:' || l.access_key::text
  );
$$;
revoke all on function public.can_watch_tv(text) from public;
grant execute on function public.can_watch_tv(text) to anon, authenticated;

create policy "waiting-room TVs receive queue signals"
  on realtime.messages for select to anon, authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and public.can_watch_tv(realtime.topic())
  );

-- As in 0038, and now also to the branch's TV if it has a link.
create or replace function public.signal_queue_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  branch uuid;
  old_branch uuid;
  tv_key uuid;
begin
  if tg_table_name = 'vitals' then
    select a.branch_id into branch from public.appointments a
    where a.id = coalesce(new.appointment_id, old.appointment_id);
  else
    branch := case when tg_op = 'DELETE' then old.branch_id else new.branch_id end;
    if tg_op = 'UPDATE' then old_branch := old.branch_id; end if;
  end if;

  if branch is not null then
    perform realtime.send(jsonb_build_object('source', tg_table_name), 'changed', 'queue:' || branch::text, true);
  end if;
  -- Moved to another branch: that branch's old queue changed too.
  if old_branch is not null and old_branch is distinct from branch then
    perform realtime.send(jsonb_build_object('source', tg_table_name), 'changed', 'queue:' || old_branch::text, true);
  end if;

  -- The TV shows neither the waitlist nor vitals.
  if tg_table_name not in ('vitals', 'waitlist_entries') then
    for tv_key in
      select l.access_key from public.branch_tv_links l where l.branch_id in (branch, old_branch)
    loop
      perform realtime.send(jsonb_build_object('source', tg_table_name), 'changed', 'tv:' || tv_key::text, true);
    end loop;
  end if;
  return null;
end;
$$;
