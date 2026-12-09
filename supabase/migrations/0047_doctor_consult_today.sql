-- "In consult" follows today's patients only. 0045 counted every visit still
-- marked "with doctor", so one left open on an earlier day (which the board
-- no longer shows) kept its doctor in a consult after the last patient left.

create or replace function public.follow_doctor_consult()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  today date := (now() at time zone 'Asia/Karachi')::date;
begin
  if new.visit_stage is not distinct from old.visit_stage then
    return null;
  end if;

  if new.visit_stage = 'with_doctor' then
    update public.practitioner_clinic
    set status = 'in_consult', status_minutes = null, status_changed_at = now()
    where practitioner_id = new.practitioner_id
      and branch_id = new.branch_id
      -- One left over from an earlier day has run out (the API shows it as
      -- available), so it's set again.
      and (
        status <> 'in_consult'
        or status_changed_at is null
        or (status_changed_at at time zone 'Asia/Karachi')::date < today
      );
  elsif old.visit_stage = 'with_doctor' then
    update public.practitioner_clinic pc
    set status = 'available', status_minutes = null, status_changed_at = now()
    where pc.practitioner_id = new.practitioner_id
      and pc.branch_id = new.branch_id
      and pc.status = 'in_consult'
      and not exists (
        select 1 from public.appointments a
        where a.practitioner_id = new.practitioner_id
          and a.branch_id = new.branch_id
          and a.visit_stage = 'with_doctor'
          and a.id <> new.id
          and (a.scheduled_start at time zone 'Asia/Karachi')::date = today
      );
  end if;
  return null;
end;
$$;

-- Doctors already stuck in a consult with nobody in.
update public.practitioner_clinic pc
set status = 'available', status_minutes = null, status_changed_at = now()
where pc.status = 'in_consult'
  and not exists (
    select 1 from public.appointments a
    where a.practitioner_id = pc.practitioner_id
      and a.branch_id = pc.branch_id
      and a.visit_stage = 'with_doctor'
      and (a.scheduled_start at time zone 'Asia/Karachi')::date
        = (now() at time zone 'Asia/Karachi')::date
  );
