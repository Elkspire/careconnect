-- Sign-in moves from phone (SMS code) to email and password. The mobile
-- stays, as a contact number on the patient: SMS and WhatsApp reminders,
-- the clinic's lists and the duplicate check read it from here now, not
-- from the sign-in.
--
-- Existing patients keep the number they signed in with, as their contact
-- mobile (E.164, with its '+'; Supabase Auth stored it without).
--
-- Phone sign-in itself is switched off in Supabase Auth, not here (see
-- supabase/config.toml locally; the dashboard on hosted projects).
-- Accounts that only have a phone can't sign in until an email is added to
-- them (Supabase dashboard: Authentication -> Users).

alter table patients add column phone text;
alter table patients
  add constraint patients_phone_format check (phone ~ '^\+[1-9][0-9]{7,14}$');
create index patients_phone_idx on patients (phone);

update patients p
set phone = '+' || u.phone
from auth.users u
where u.id = p.id
  and p.phone is null
  and u.phone is not null
  and u.phone <> ''
  and ('+' || u.phone) ~ '^\+[1-9][0-9]{7,14}$';
