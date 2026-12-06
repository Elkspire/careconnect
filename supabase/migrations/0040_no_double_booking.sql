-- A slot can never be double-booked. Booking already checks this in code
-- (under a per-doctor lock), but anything else that writes appointments,
-- like a seed, a script or a future feature, went unchecked. Now the
-- database refuses it too.

-- btree_gist lets one exclusion constraint compare uuids with = alongside
-- time ranges with &&.
create extension if not exists btree_gist with schema extensions;

-- (Every appointment already ends after it starts: 0001_init.sql checks
-- that, which the time ranges below rely on.)

-- Stop here, saying why, if double bookings already exist: they need a
-- person to decide which one to move.
do $$
declare
  clashes int;
begin
  select count(*) into clashes
  from appointments a
  join appointments b
    on b.practitioner_id = a.practitioner_id
   and b.branch_id = a.branch_id
   and b.id > a.id
   and b.scheduled_start < a.scheduled_end
   and a.scheduled_start < b.scheduled_end
  where a.status in ('booked', 'checked_in')
    and b.status in ('booked', 'checked_in');
  if clashes > 0 then
    raise exception
      '% pair(s) of active appointments overlap for the same doctor and branch. Cancel or move one of each before applying this migration.',
      clashes;
  end if;
end $$;

-- No two active appointments (booked or checked in) for the same doctor at
-- the same branch may overlap. Ranges are [start, end): one appointment
-- ending at 10:20 and the next starting at 10:20 is fine. Cancelled,
-- completed and no-show appointments don't hold their time.
alter table appointments
  add constraint appointments_no_double_booking
  exclude using gist (
    practitioner_id with =,
    branch_id with =,
    tstzrange(scheduled_start, scheduled_end, '[)') with &&
  )
  where (status in ('booked', 'checked_in'));
