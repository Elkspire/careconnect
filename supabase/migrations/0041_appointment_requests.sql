-- Booking from the clinic side (the plan's Schedule screen): staff book on a
-- patient's behalf, and a doctor can ask for patients' own app/web bookings
-- to wait for the front desk to accept them ("Pending requests").
--
-- A request holds its slot like a booking does, so nobody else is offered
-- it while the clinic decides. Accepting makes it 'booked'; declining
-- cancels it. Ones still waiting when their time has passed are cancelled
-- by the evening no-show job.

alter type appointment_status add value if not exists 'requested' before 'booked';

-- Why the patient is coming, as typed by the patient or by staff booking it.
alter table appointments
  add column reason text check (char_length(reason) <= 300);

-- Off by default: patients' bookings are confirmed straight away, as before.
alter table practitioner_clinic
  add column requires_approval boolean not null default false;
