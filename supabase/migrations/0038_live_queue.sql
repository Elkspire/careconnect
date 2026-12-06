-- Live queue: a "something changed" signal per branch, sent on a private
-- Supabase Realtime channel ("queue:<branch id>"). It carries no patient
-- data; screens reload the queue through the API when it arrives.

-- Who may listen: active staff of that branch.
create or replace function public.can_watch_branch_queue(topic text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.branch_staff s
    where s.user_id = auth.uid()
      and s.status = 'active'
      and topic = 'queue:' || s.branch_id::text
  );
$$;
revoke all on function public.can_watch_branch_queue(text) from public;
grant execute on function public.can_watch_branch_queue(text) to authenticated;

-- Listening only. With no insert policy, browsers can't send on these
-- channels; only the triggers below can.
create policy "branch staff receive queue signals"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and public.can_watch_branch_queue(realtime.topic())
  );

-- Sends the signal. Realtime only delivers it once the transaction
-- commits, so a rolled-back write never reaches anyone.
create or replace function public.signal_queue_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  branch uuid;
  old_branch uuid;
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
  return null;
end;
$$;

create trigger appointments_queue_signal
  after insert or update or delete on public.appointments
  for each row execute function public.signal_queue_change();

create trigger waitlist_entries_queue_signal
  after insert or update or delete on public.waitlist_entries
  for each row execute function public.signal_queue_change();

create trigger vitals_queue_signal
  after insert or update or delete on public.vitals
  for each row execute function public.signal_queue_change();