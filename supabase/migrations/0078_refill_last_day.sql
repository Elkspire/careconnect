-- Refill reminders come twice: "running low" (reminded_at, 5 days ahead)
-- and "runs out tomorrow" (this). Both are cleared when the patient counts
-- what's left again.
alter table medication_supplies add column last_day_reminded_at timestamptz;
