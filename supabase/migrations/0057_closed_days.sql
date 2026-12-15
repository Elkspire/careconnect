-- A closed day can't be edited, whoever is asking. The API already refuses
-- a payment once the day is closed; this holds in the database too, for a
-- script, the SQL editor, or a delete that cascades. The owner reopening
-- the day is the way to change it.

create or replace function public.is_day_closed(p_branch uuid, p_at timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.day_closes d
    where d.branch_id = p_branch
      and d.business_date = (p_at at time zone 'Asia/Karachi')::date
      and d.reopened_at is null
  );
$$;

revoke execute on function public.is_day_closed(uuid, timestamptz) from public, anon, authenticated;

-- Payments: none added to, changed in or taken out of a closed day.
create or replace function public.keep_closed_payments()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  branch uuid;
begin
  if tg_op = 'INSERT' then
    -- A wallet's money has already moved by the time it's recorded, so it's
    -- never turned away (the day can't be closed while one is waiting).
    if new.method not in ('cash', 'card') then
      return new;
    end if;
  elsif tg_op = 'UPDATE' then
    -- Not the sums, e.g. a deleted user's name being cleared.
    if (new.invoice_id, new.amount, new.method, new.received_at)
      is not distinct from (old.invoice_id, old.amount, old.method, old.received_at) then
      return new;
    end if;
  end if;

  if tg_op <> 'INSERT' then
    -- Already gone when its invoice is what's being deleted: see below.
    select i.branch_id into branch from public.invoices i where i.id = old.invoice_id;
    if public.is_day_closed(branch, old.received_at) then
      raise exception 'That day is closed; its payments can''t be changed'
        using errcode = 'restrict_violation';
    end if;
  end if;
  if tg_op <> 'DELETE' then
    select i.branch_id into branch from public.invoices i where i.id = new.invoice_id;
    if public.is_day_closed(branch, new.received_at) then
      raise exception 'That day is closed; its payments can''t be changed'
        using errcode = 'restrict_violation';
    end if;
    return new;
  end if;
  return old;
end;
$$;

create trigger invoice_payments_keep_closed
  before insert or update or delete on invoice_payments
  for each row execute function public.keep_closed_payments();

-- Nor the invoice they're on, which would take them with it. A practice
-- being deleted goes whole: its own row has gone by then.
create or replace function public.keep_closed_invoices()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from public.organisations o where o.id = old.organisation_id)
    and exists (
      select 1 from public.invoice_payments p
      where p.invoice_id = old.id and public.is_day_closed(old.branch_id, p.received_at)
    ) then
    raise exception 'This invoice was paid on a day that''s closed; it can''t be deleted'
      using errcode = 'restrict_violation';
  end if;
  return old;
end;
$$;

create trigger invoices_keep_closed
  before delete on invoices
  for each row execute function public.keep_closed_invoices();

-- A close stays as it was counted: it can only be reopened, once. Foreign
-- keys get through (a deleted practice, a deleted user's name): they run
-- inside another trigger.
create or replace function public.keep_day_closes()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if pg_trigger_depth() > 1 then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  -- expected_cash is worked out from the others, after this runs.
  if tg_op = 'UPDATE' and old.reopened_at is null and new.reopened_at is not null
    and to_jsonb(new) - array['reopened_at', 'reopened_by', 'expected_cash']
      = to_jsonb(old) - array['reopened_at', 'reopened_by', 'expected_cash'] then
    return new;
  end if;
  raise exception 'A day''s close can''t be changed; reopen the day and close it again'
    using errcode = 'restrict_violation';
end;
$$;

create trigger day_closes_keep
  before update or delete on day_closes
  for each row execute function public.keep_day_closes();
