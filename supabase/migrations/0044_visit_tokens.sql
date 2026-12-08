-- Check-in at the front desk (the plan's four-step wizard): a daily token per
-- doctor ("A-012", the 12th patient checked in for that doctor today), the
-- quick triage flags, the patient's consent, and who pays and when.

-- ---- each doctor's token letter at a branch ----
-- The first letter of their name ("Dr." aside) if no one else at the branch
-- has it, else the first free letter. Null only past 26 doctors at a branch.
alter table practitioner_clinic
  add column token_prefix text check (token_prefix ~ '^[A-Z]$');
alter table practitioner_clinic
  add constraint practitioner_clinic_token_prefix_unique unique (branch_id, token_prefix);

create or replace function public.free_token_prefix(branch uuid, doctor uuid)
returns text
language sql stable
set search_path = ''
as $$
  select c.letter
  from (
    -- Their initial first, then A to Z.
    select upper(left(regexp_replace(p.full_name, '^\s*(dr\.?\s+)?', '', 'i'), 1)) as letter, 0 as rank
    from public.practitioners p where p.id = doctor
    union all
    select chr(65 + i), 1 + i from generate_series(0, 25) as i
  ) c
  where c.letter ~ '^[A-Z]$'
    and not exists (
      select 1 from public.practitioner_clinic pc
      where pc.branch_id = branch and pc.token_prefix = c.letter
    )
  order by c.rank
  limit 1;
$$;

do $$
declare
  r record;
begin
  for r in select pc.id, pc.branch_id, pc.practitioner_id
           from practitioner_clinic pc
           join practitioners p on p.id = pc.practitioner_id
           order by pc.branch_id, p.full_name, pc.id
  loop
    update practitioner_clinic
    set token_prefix = public.free_token_prefix(r.branch_id, r.practitioner_id)
    where id = r.id;
  end loop;
end $$;

create or replace function public.assign_token_prefix()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.token_prefix is null then
    -- One doctor joining a branch at a time, so two can't take the same letter.
    perform pg_advisory_xact_lock(hashtextextended('token_prefix:' || new.branch_id::text, 0));
    new.token_prefix := public.free_token_prefix(new.branch_id, new.practitioner_id);
  end if;
  return new;
end;
$$;

create trigger practitioner_clinic_token_prefix
  before insert on practitioner_clinic
  for each row execute function public.assign_token_prefix();

-- ---- the visit ----
alter table appointments
  -- 12 in "A-012": counts up from 1 per doctor, branch and (clinic) day.
  add column token_number int check (token_number > 0),
  -- Quick triage at check-in; any flag makes the visit urgent.
  add column triage_flags text[] not null default '{}'
    check (triage_flags <@ array['chest_pain', 'difficulty_breathing', 'heavy_bleeding', 'fainting', 'high_fever_child', 'pregnant_with_pain']),
  -- The patient agreed to treatment and to their data being stored.
  add column consented_at timestamptz,
  -- Who pays for this visit, and whether the desk collects before or after.
  add column payer patient_payer,
  add column collect_payment text check (collect_payment in ('after_consult', 'advance'));

create unique index appointments_daily_token_unique
  on appointments (practitioner_id, branch_id, ((scheduled_start at time zone 'Asia/Karachi')::date), token_number)
  where token_number is not null;

-- The next token on check-in, however the check-in happens.
create or replace function public.issue_visit_token()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  day date := (new.scheduled_start at time zone 'Asia/Karachi')::date;
begin
  if new.status = 'checked_in' and new.token_number is null then
    -- Two desks checking in for the same doctor wait for each other here.
    perform pg_advisory_xact_lock(hashtextextended(
      'visit_token:' || new.practitioner_id::text || ':' || new.branch_id::text || ':' || day::text, 0));
    select coalesce(max(a.token_number), 0) + 1 into new.token_number
    from public.appointments a
    where a.practitioner_id = new.practitioner_id
      and a.branch_id = new.branch_id
      and (a.scheduled_start at time zone 'Asia/Karachi')::date = day;
  end if;
  return new;
end;
$$;

create trigger appointments_issue_visit_token
  before insert or update on appointments
  for each row execute function public.issue_visit_token();

-- Patients already checked in get theirs, in the order they arrived.
do $$
declare
  r record;
begin
  for r in select id from appointments
           where status = 'checked_in' and token_number is null
           order by stage_changed_at nulls last, scheduled_start
  loop
    update appointments set token_number = null where id = r.id;
  end loop;
end $$;
