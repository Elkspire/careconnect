-- Live record: a doctor's open record reloads when vitals are saved for
-- that person. A data-free "changed" signal on a private channel per branch
-- and person ("record:<branch>:<patient>[:<family member>]"), for the same
-- branch staff who get the queue signal (0038). The queue's own signal
-- reloads every record open at the branch, and each reload is an audited
-- look at the record, so the record listens to this one instead.

create or replace function public.can_watch_branch_queue(topic text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.branch_staff s
    where s.user_id = auth.uid()
      and s.status = 'active'
      and (topic = 'queue:' || s.branch_id::text
        or topic like 'record:' || s.branch_id::text || ':%')
  );
$$;

create or replace function public.signal_record_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  visit record;
begin
  select a.branch_id, a.patient_id, a.family_member_id into visit
  from public.appointments a
  where a.id = coalesce(new.appointment_id, old.appointment_id);
  if found then
    perform realtime.send(
      '{}'::jsonb,
      'changed',
      'record:' || visit.branch_id::text || ':' || visit.patient_id::text
        || coalesce(':' || visit.family_member_id::text, ''),
      true
    );
  end if;
  return null;
end;
$$;

create trigger vitals_record_signal
  after insert or update or delete on public.vitals
  for each row execute function public.signal_record_change();
