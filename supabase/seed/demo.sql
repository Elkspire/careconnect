-- Demo data for testing the app by hand locally, on top of seed.sql.
-- Applied by `pnpm dev:local` (scripts/dev-local.mjs) every time it starts,
-- so it must stay safe to run repeatedly. Each run moves the demo queue to
-- today: demo appointments are deleted (with their vitals and notes) and
-- re-created around the current time.
--
-- What it adds, all signing in with OTP 123456 (supabase/config.toml):
--   +923001110000  platform admin (no clinic)
--   +923005556666  junior doctor at Khan Skin Clinic, assigned two patients
--   +923002220000  Dr. Hina Shah, doctor at Khan Skin Clinic (Gulberg)
--   +923003330000  Sadia Bibi, nurse at Gulberg
--   +923004440000  Imran Ali, billing at Gulberg
--   Khan Skin Clinic gets a second branch, DHA (owner: Dr. Ayesha Khan)
--   A queue at both branches for today, in mixed states
--
-- Local only: never run this against a hosted database.

-- ---- sign-in identities (skipped if that phone already has an account) ----
do $$
declare
  demo record;
begin
  for demo in
    select * from (values
      ('923001110000', '44444444-4444-4444-4444-444444444444'::uuid),
      ('923005556666', '55555555-5555-5555-5555-555555555555'::uuid),
      ('923002220000', '77777777-7777-7777-7777-777777777777'::uuid),
      ('923003330000', '88888888-8888-8888-8888-888888888888'::uuid),
      ('923004440000', '99999999-9999-9999-9999-999999999999'::uuid)
    ) as v(phone, id)
  loop
    if not exists (select 1 from auth.users where phone = demo.phone) then
      -- Same column set as seed.sql (see the note there on the four tokens).
      insert into auth.users (
        instance_id, id, aud, role, phone, phone_confirmed_at,
        created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
        is_sso_user, is_anonymous,
        confirmation_token, recovery_token, email_change_token_new, email_change
      ) values (
        '00000000-0000-0000-0000-000000000000', demo.id,
        'authenticated', 'authenticated', demo.phone, now(),
        now(), now(), '{"provider":"phone","providers":["phone"]}', '{}',
        false, false,
        '', '', '', ''
      );
    end if;
  end loop;
end $$;

insert into public.platform_admins (id)
select id from auth.users where phone = '923001110000'
on conflict do nothing;

-- ---- a second branch of Khan Skin Clinic, for the branch switcher ----
insert into public.branches (
  id, organisation_id, slug, name, city, area, address, phone
) values (
  'cccccccc-0000-0000-0000-0000000000d5',
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  'khan-skin-clinic-dha',
  'Khan Skin Clinic DHA', 'Lahore', 'DHA Phase 5', '12 Y Block, DHA Phase 5, Lahore',
  '+924235987654'
)
on conflict (id) do update set
  organisation_id = excluded.organisation_id,
  name = excluded.name, area = excluded.area, address = excluded.address;
-- Before this file knew about organisations, DHA was its own clinic, which
-- 0027_organisations.sql turned into its own organisation. It's now empty.
delete from public.organisations o
where o.id = 'cccccccc-0000-0000-0000-0000000000d5'
  and not exists (select 1 from public.branches b where b.organisation_id = o.id);

insert into public.practitioner_clinic (
  practitioner_id, branch_id, consultation_fee, slot_length_minutes,
  daily_patient_cap, timings, is_active, cancellation_window_hours
)
select
  '11111111-1111-1111-1111-111111111111', 'cccccccc-0000-0000-0000-0000000000d5',
  3000, 20, 30, timings, true, 1
from public.practitioner_clinic
where practitioner_id = '11111111-1111-1111-1111-111111111111'
  and branch_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
on conflict (practitioner_id, branch_id) do nothing;

insert into public.branch_staff (branch_id, user_id, role, status)
values ('cccccccc-0000-0000-0000-0000000000d5', '11111111-1111-1111-1111-111111111111', 'owner', 'active')
on conflict (branch_id, user_id) do update set role = 'owner', status = 'active';

-- The seeded receptionist has a name, so the Staff page and the audit
-- trail don't show a phone number.
update public.branch_staff set full_name = 'Nadia Hussain'
where user_id = '33333333-3333-3333-3333-333333333333'
  and (full_name is null or full_name = 'Sana Malik');

-- ---- a junior doctor at Khan Skin Clinic (Gulberg) ----
-- (The old 'assistant' role was folded into junior_doctor; see schema.ts.)
-- Junior doctors prescribe, so they have a practitioner profile, like any
-- invited junior doctor; their prescriptions wait for the owner's co-sign.
insert into public.practitioners (
  id, slug, full_name, gender, practitioner_type, council_registration_no,
  verification_status, verified_at, bio, languages
)
select id, 'dr-usman-tariq', 'Dr. Usman Tariq', 'male', 'doctor', 'PMDC-67890',
       'verified', now(), 'Junior doctor at Khan Skin Clinic.', array['en', 'ur']
from auth.users where phone = '923005556666'
on conflict (id) do nothing;

insert into public.branch_staff (branch_id, user_id, role, status, full_name)
select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', id, 'junior_doctor', 'active', 'Dr. Usman Tariq'
from auth.users where phone = '923005556666'
on conflict (branch_id, user_id) do update
  set role = 'junior_doctor', status = 'active', full_name = excluded.full_name;

-- ---- the plan's other roles at Gulberg: doctor, nurse, billing ----
-- A doctor writes notes and prescriptions, so needs a practitioner profile.
insert into public.practitioners (
  id, slug, full_name, gender, practitioner_type, council_registration_no,
  verification_status, verified_at, bio, languages
)
select id, 'dr-hina-shah', 'Dr. Hina Shah', 'female', 'doctor', 'PMDC-54321',
       'verified', now(), 'Dermatologist at Khan Skin Clinic.', array['en', 'ur']
from auth.users where phone = '923002220000'
on conflict (id) do nothing;

insert into public.branch_staff (branch_id, user_id, role, status, full_name)
select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', u.id, v.role::public.clinic_staff_role, 'active', v.full_name
from (values
  ('923002220000', 'doctor', 'Dr. Hina Shah'),
  ('923003330000', 'nurse', 'Sadia Bibi'),
  ('923004440000', 'billing', 'Imran Ali')
) as v(phone, role, full_name)
join auth.users u on u.phone = v.phone
on conflict (branch_id, user_id) do update
  set role = excluded.role, status = 'active', full_name = excluded.full_name;

-- ---- demo patients (no sign-in of their own; they only appear in clinic queues) ----
insert into public.patients (id, full_name, gender, dob, preferred_language) values
  ('dddddddd-0000-0000-0000-000000000001', 'Muhammad Imran Qureshi', 'male', '1968-03-14', 'ur'),
  ('dddddddd-0000-0000-0000-000000000002', 'Ayesha Siddiqui', 'female', '2000-07-02', 'en'),
  ('dddddddd-0000-0000-0000-000000000003', 'Zubaida Khan', 'female', '1955-11-20', 'ur'),
  ('dddddddd-0000-0000-0000-000000000004', 'Hamza Raza', 'male', '1991-01-09', 'ur-Latn'),
  ('dddddddd-0000-0000-0000-000000000005', 'Sana Malik', 'female', '1987-05-27', 'en')
on conflict (id) do nothing;

-- A duplicate to review (Patients → Review duplicates): Imran Qureshi
-- signed up a second time as "M. Imran Qureshi", with the same CNIC.
insert into public.patients (id, full_name, gender, dob, preferred_language, national_id) values
  ('dddddddd-0000-0000-0000-000000000006', 'M. Imran Qureshi', 'male', '1968-03-14', 'ur', '61101-5512847-3')
on conflict (id) do nothing;

-- And Bilal added himself as a family member: same mobile, same date of birth.
update public.patients set dob = '1990-06-15'
where id = '22222222-2222-2222-2222-222222222222' and dob is null;
insert into public.family_members (id, patient_id, full_name, relationship, dob, gender) values
  ('ffffffff-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'Bilal Ahmed', 'other', '1990-06-15', 'male')
on conflict (id) do nothing;

-- CNICs (Hamza's is missing, as some always are) and what the practice
-- notes about each: acuity, primary doctor, Sana discharged.
update public.patients p set national_id = v.cnic
from (values
  ('dddddddd-0000-0000-0000-000000000001'::uuid, '61101-5512847-3'),
  ('dddddddd-0000-0000-0000-000000000002'::uuid, '35202-7712345-8'),
  ('dddddddd-0000-0000-0000-000000000003'::uuid, '42101-3344556-2'),
  ('dddddddd-0000-0000-0000-000000000005'::uuid, '37405-2219876-4')
) as v(id, cnic)
where p.id = v.id;

insert into public.practice_patients (organisation_id, patient_id, acuity, primary_doctor_id, discharged_at)
select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', v.patient_id, v.acuity::public.patient_acuity, d.id, v.discharged_at
from (values
  ('dddddddd-0000-0000-0000-000000000001'::uuid, 'high', 'dr-ayesha-khan', null::timestamptz),
  ('dddddddd-0000-0000-0000-000000000002'::uuid, 'low', 'dr-usman-tariq', null),
  ('dddddddd-0000-0000-0000-000000000003'::uuid, 'medium', 'dr-hina-shah', null),
  ('dddddddd-0000-0000-0000-000000000004'::uuid, 'medium', null, null),
  ('dddddddd-0000-0000-0000-000000000005'::uuid, 'low', 'dr-ayesha-khan', now() - interval '10 days')
) as v(patient_id, acuity, doctor_slug, discharged_at)
left join public.practitioners d on d.slug = v.doctor_slug
on conflict (organisation_id, patient_id, family_member_id) do update
  set acuity = excluded.acuity,
      primary_doctor_id = excluded.primary_doctor_id,
      discharged_at = excluded.discharged_at;

insert into public.patient_assignments (branch_id, junior_doctor_user_id, patient_id)
select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', u.id, p.id
from auth.users u
cross join (values ('dddddddd-0000-0000-0000-000000000001'::uuid), ('dddddddd-0000-0000-0000-000000000002'::uuid)) as p(id)
where u.phone = '923005556666'
  and not exists (
    select 1 from public.patient_assignments a
    where a.branch_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' and a.junior_doctor_user_id = u.id and a.patient_id = p.id
  );

-- ---- today's queue, re-created around the current time ----
delete from public.appointments where id::text like 'eeeeeeee-0000-0000-0000-%';

-- Past visits for the duplicates above, so the clinic has seen both sides.
insert into public.appointments (
  id, patient_id, subject_type, family_member_id, practitioner_id, branch_id,
  scheduled_start, scheduled_end, status, booked_by_user_id
) values
  ('eeeeeeee-0000-0000-0000-000000000101', 'dddddddd-0000-0000-0000-000000000006', 'self', null,
   '11111111-1111-1111-1111-111111111111', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
   date_trunc('hour', now()) - interval '30 days', date_trunc('hour', now()) - interval '30 days' + interval '20 minutes',
   'completed', '11111111-1111-1111-1111-111111111111'),
  ('eeeeeeee-0000-0000-0000-000000000102', '22222222-2222-2222-2222-222222222222', 'family_member', 'ffffffff-0000-0000-0000-000000000001',
   '11111111-1111-1111-1111-111111111111', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
   date_trunc('hour', now()) - interval '20 days', date_trunc('hour', now()) - interval '20 days' + interval '20 minutes',
   'completed', '11111111-1111-1111-1111-111111111111');

with slot as (
  -- The current 20-minute slot, and today's bounds, in Pakistan time.
  select
    date_bin('20 minutes', now(), day_start) as base,
    day_start
  from (select (date_trunc('day', now() at time zone 'Asia/Karachi') at time zone 'Asia/Karachi') as day_start) d
),
demo (id, patient_id, branch_id, minutes, status) as (values
  ('eeeeeeee-0000-0000-0000-000000000001'::uuid, 'dddddddd-0000-0000-0000-000000000003'::uuid, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::uuid, -100, 'completed'),
  ('eeeeeeee-0000-0000-0000-000000000002', 'dddddddd-0000-0000-0000-000000000001', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', -40, 'checked_in'),
  ('eeeeeeee-0000-0000-0000-000000000003', 'dddddddd-0000-0000-0000-000000000002', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', -20, 'checked_in'),
  ('eeeeeeee-0000-0000-0000-000000000004', '22222222-2222-2222-2222-222222222222', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 20, 'booked'),
  ('eeeeeeee-0000-0000-0000-000000000005', 'dddddddd-0000-0000-0000-000000000004', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 60, 'booked'),
  ('eeeeeeee-0000-0000-0000-000000000006', 'dddddddd-0000-0000-0000-000000000005', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', -60, 'no_show'),
  ('eeeeeeee-0000-0000-0000-000000000007', 'dddddddd-0000-0000-0000-000000000004', 'cccccccc-0000-0000-0000-0000000000d5', -20, 'checked_in'),
  ('eeeeeeee-0000-0000-0000-000000000008', 'dddddddd-0000-0000-0000-000000000005', 'cccccccc-0000-0000-0000-0000000000d5', 40, 'booked')
)
insert into public.appointments (
  id, patient_id, practitioner_id, branch_id, scheduled_start, scheduled_end, status, booked_by_user_id
)
select
  demo.id, demo.patient_id, '11111111-1111-1111-1111-111111111111', demo.branch_id,
  start_at, start_at + interval '20 minutes', demo.status::public.appointment_status,
  '11111111-1111-1111-1111-111111111111'
from demo, slot,
  -- Kept inside today, so testing just after midnight or late at night
  -- still shows the whole queue on the Today page.
  lateral (select least(greatest(slot.base + make_interval(mins => demo.minutes), slot.day_start + interval '30 minutes'),
                        slot.day_start + interval '23 hours 20 minutes') as start_at) t;
