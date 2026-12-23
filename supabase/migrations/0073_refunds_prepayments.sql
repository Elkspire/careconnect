-- Refunds get their own permission and go in the audit trail (the API
-- writes those entries); a visit type can be paid when it's booked in the
-- app; money paid in the app can go back the same way.

-- 1. issueRefunds: separate from billingPayments. Receptionists and billing
-- staff can be given it; nobody has it until the owner turns it on, so
-- it's added to what's switched off for everyone who could hold it.
alter table branch_staff drop constraint branch_staff_revoked_permissions_valid;
alter table branch_staff
  add constraint branch_staff_revoked_permissions_valid check (
    revoked_permissions <@ array[
      'viewRecords', 'editRecords', 'writePrescriptions', 'signWithoutCosign',
      'manageSchedule', 'acceptAppointmentRequests', 'messagePatients',
      'billingPayments', 'issueRefunds', 'runCampaigns', 'exportData', 'manageTeam'
    ]::text[]
  );
update branch_staff
set revoked_permissions = array_append(revoked_permissions, 'issueRefunds')
where role in ('receptionist', 'billing')
  and not ('issueRefunds' = any (revoked_permissions));

-- 2. Paid when booked: the doctor's choice, per visit type.
alter table practice_visit_types
  add column prepay boolean not null default false;

-- A visit waiting for that payment holds its slot until payment_due_at
-- (the API cancels it after that, "not paid in time").
alter table appointments
  add column payment_due_at timestamptz,
  add constraint appointments_payment_due check (
    (status = 'awaiting_payment') = (payment_due_at is not null)
  );
create index appointments_awaiting_payment_idx on appointments (payment_due_at)
  where status = 'awaiting_payment';

alter table appointments drop constraint appointments_no_double_booking;
alter table appointments
  add constraint appointments_no_double_booking
  exclude using gist (
    practitioner_id with =,
    branch_id with =,
    tstzrange(scheduled_start, scheduled_end, '[)') with &&
  )
  where (status in ('awaiting_payment', 'requested', 'booked', 'checked_in'));

-- The visit an in-app payment pays for in advance. It has no bill until
-- the money comes; the bill is opened then (online_payment_items).
alter table online_payments
  add column appointment_id uuid references appointments (id) on delete set null;
create index online_payments_appointment_idx on online_payments (appointment_id)
  where appointment_id is not null;

-- 3. A refund sent back through the payment provider that took it in the
-- app (CareConnect's account), not handed over at the desk. It isn't the
-- desk's money, so it can happen on a closed day, at any hour; the
-- provider's side is tracked on the online payment (refund_status).
alter table invoice_refunds
  add column via_gateway boolean not null default false;
-- Automatic ones (the visit was cancelled) have no person behind them.
alter table invoice_refunds
  add column automatic boolean not null default false;

create or replace function public.keep_refunds()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if not new.via_gateway and public.is_day_closed(
      (select i.branch_id from public.invoices i where i.id = new.invoice_id), new.refunded_at
    ) then
      raise exception 'That day is closed; nothing can be refunded in it'
        using errcode = 'restrict_violation';
    end if;
    return new;
  end if;
  if pg_trigger_depth() > 1 then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  raise exception 'A refund can''t be changed'
    using errcode = 'restrict_violation';
end;
$$;
