-- A booking request waiting for the clinic (0041) holds its slot just like
-- a booking: widen 0040's guard so the database refuses an overlap with one
-- too. Its own file because a new enum value can't be used in the same
-- transaction that adds it.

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
  where a.status in ('requested', 'booked', 'checked_in')
    and b.status in ('requested', 'booked', 'checked_in');
  if clashes > 0 then
    raise exception
      '% pair(s) of appointments or requests overlap for the same doctor and branch. Cancel or move one of each before applying this migration.',
      clashes;
  end if;
end $$;

alter table appointments drop constraint appointments_no_double_booking;
alter table appointments
  add constraint appointments_no_double_booking
  exclude using gist (
    practitioner_id with =,
    branch_id with =,
    tstzrange(scheduled_start, scheduled_end, '[)') with &&
  )
  where (status in ('requested', 'booked', 'checked_in'));
