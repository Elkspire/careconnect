-- Where a checked-in patient is in the clinic: waiting, having vitals taken,
-- ready for the doctor, with the doctor, or at billing (the plan's front-desk
-- queue board). Only a checked-in visit has a stage; finishing at billing
-- completes the appointment.

create type visit_stage as enum ('waiting', 'vitals', 'ready', 'with_doctor', 'billing');

alter table appointments
  add column visit_stage visit_stage,
  -- When it moved to its current stage, for "waiting 34 min".
  add column stage_changed_at timestamptz;

-- Patients already checked in start out waiting.
update appointments
set visit_stage = 'waiting', stage_changed_at = updated_at
where status = 'checked_in';

-- Kept here rather than in every write: checking in (however it happens)
-- starts the patient off waiting, and any way out of checked_in (completed,
-- cancelled, no-show) clears the stage.
create or replace function public.track_visit_stage()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status <> 'checked_in' then
    new.visit_stage := null;
  elsif new.visit_stage is null then
    new.visit_stage := 'waiting';
  end if;

  if tg_op = 'INSERT' then
    new.stage_changed_at := case when new.visit_stage is null then null else now() end;
  elsif new.visit_stage is distinct from old.visit_stage then
    new.stage_changed_at := case when new.visit_stage is null then null else now() end;
  end if;
  return new;
end;
$$;

create trigger appointments_track_visit_stage
  before insert or update on appointments
  for each row execute function public.track_visit_stage();

alter table appointments
  add constraint appointments_stage_only_when_checked_in
  check ((status = 'checked_in') = (visit_stage is not null));
