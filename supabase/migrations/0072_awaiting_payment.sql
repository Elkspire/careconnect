-- A visit booked in the app whose doctor wants it paid first (0073): it
-- holds its slot for a few minutes while the patient pays. On its own
-- because a new enum value can't be used in the transaction that adds it.
alter type appointment_status add value if not exists 'awaiting_payment' before 'requested';
