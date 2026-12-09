-- Where each doctor is right now at a branch, for the front desk and the
-- patients waiting: available, in a consult, on a prayer break, or running
-- late (by how much). Set from the Today page; "in consult" also follows the
-- queue board (see below).

create type doctor_status as enum ('available', 'in_consult', 'prayer_break', 'running_late');

alter table practitioner_clinic
  add column status doctor_status not null default 'available',
  -- Running late: by how many minutes. Prayer break: back in how many.
  add column status_minutes integer check (status_minutes between 1 and 240),
  add column status_changed_at timestamptz,
  -- The last "running late" message sent to this doctor's patients, so the
  -- desk doesn't text them twice for the same delay.
  add column delay_notified_at timestamptz,
  add column delay_notified_minutes integer;

alter table practitioner_clinic
  add constraint practitioner_clinic_late_has_minutes
  check (status <> 'running_late' or status_minutes is not null);

-- Calling a patient in puts their doctor in a consult; when the last of the
-- doctor's patients leaves "with doctor" they're available again. A status
-- the desk set by hand (prayer break, running late) is left alone on the
-- way out.
create or replace function public.follow_doctor_consult()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.visit_stage is not distinct from old.visit_stage then
    return null;
  end if;

  if new.visit_stage = 'with_doctor' then
    update public.practitioner_clinic
    set status = 'in_consult', status_minutes = null, status_changed_at = now()
    where practitioner_id = new.practitioner_id
      and branch_id = new.branch_id
      and status <> 'in_consult';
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
      );
  end if;
  return null;
end;
$$;

create trigger appointments_follow_doctor_consult
  after update of visit_stage, status on appointments
  for each row execute function public.follow_doctor_consult();

-- A status change (or a delay text going out) shows on every desk's board,
-- like a queue change (0038).
create trigger practitioner_clinic_queue_signal
  after update of status, status_minutes, delay_notified_at on public.practitioner_clinic
  for each row execute function public.signal_queue_change();
