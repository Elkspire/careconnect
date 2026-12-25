-- Caregivers are invited by email: there's no SMS service. The mobile
-- stays for when there is one, so it's optional now.
alter table call_guests add column email text;
alter table call_guests alter column phone drop not null;