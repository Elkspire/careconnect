-- Demo data for testing the app by hand locally, on top of seed.sql.
-- Applied by `pnpm dev:local` (scripts/dev-local.mjs) every time it starts,
-- so it must stay safe to run repeatedly. Each run moves the demo queue to
-- today: demo appointments are deleted (with their vitals and notes) and
-- re-created around the current time.
--
-- What it adds, all signing in with password "careconnect123":
--   admin@example.com          platform admin (no clinic)
--   usman.tariq@example.com    junior doctor at Khan Skin Clinic, assigned two patients
--   hina.shah@example.com      Dr. Hina Shah, doctor at Khan Skin Clinic (Gulberg)
--   sadia.bibi@example.com     Sadia Bibi, nurse at Gulberg
--   imran.ali@example.com      Imran Ali, billing at Gulberg
-- and moves seed.sql's three accounts (owner, patient, receptionist) to
-- email sign-in too, for databases seeded when sign-in was by phone.
--   Khan Skin Clinic gets a second branch, DHA (owner: Dr. Ayesha Khan)
--   A queue at both branches for today, in mixed states
--
-- Local only: never run this against a hosted database.

-- ---- sign-in identities: email + password, no phone ----
do $$
declare
  demo record;
begin
  for demo in
    select * from (values
      ('11111111-1111-1111-1111-111111111111'::uuid, 'ayesha.khan@example.com'),
      ('22222222-2222-2222-2222-222222222222'::uuid, 'bilal.ahmed@example.com'),
      ('33333333-3333-3333-3333-333333333333'::uuid, 'nadia.hussain@example.com'),
      ('44444444-4444-4444-4444-444444444444'::uuid, 'admin@example.com'),
      ('55555555-5555-5555-5555-555555555555'::uuid, 'usman.tariq@example.com'),
      ('77777777-7777-7777-7777-777777777777'::uuid, 'hina.shah@example.com'),
      ('88888888-8888-8888-8888-888888888888'::uuid, 'sadia.bibi@example.com'),
      ('99999999-9999-9999-9999-999999999999'::uuid, 'imran.ali@example.com')
    ) as v(id, email)
  loop
    if exists (select 1 from auth.users where id = demo.id) then
      update auth.users set
        email = demo.email,
        encrypted_password = extensions.crypt('careconnect123', extensions.gen_salt('bf')),
        email_confirmed_at = coalesce(email_confirmed_at, now()),
        phone = null,
        phone_confirmed_at = null,
        raw_app_meta_data = '{"provider":"email","providers":["email"]}'
      where id = demo.id;
    else
      -- Same column set as seed.sql (see the note there on the four tokens).
      insert into auth.users (
        instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
        is_sso_user, is_anonymous,
        confirmation_token, recovery_token, email_change_token_new, email_change
      ) values (
        '00000000-0000-0000-0000-000000000000', demo.id,
        'authenticated', 'authenticated', demo.email,
        extensions.crypt('careconnect123', extensions.gen_salt('bf')), now(),
        now(), now(), '{"provider":"email","providers":["email"]}', '{}',
        false, false,
        '', '', '', ''
      );
    end if;
    delete from auth.identities where user_id = demo.id and provider = 'phone';
    insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (demo.id::text, demo.id,
            jsonb_build_object('sub', demo.id::text, 'email', demo.email, 'email_verified', true),
            'email', now(), now(), now())
    on conflict (provider_id, provider) do update set identity_data = excluded.identity_data;
  end loop;
end $$;

-- The patient's mobile, now a contact number.
update public.patients set phone = '+923007654321'
where id = '22222222-2222-2222-2222-222222222222' and phone is null;

insert into public.platform_admins (id)
select '44444444-4444-4444-4444-444444444444'::uuid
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
from auth.users where id = '55555555-5555-5555-5555-555555555555'
on conflict (id) do nothing;

insert into public.branch_staff (branch_id, user_id, role, status, full_name)
select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', id, 'junior_doctor', 'active', 'Dr. Usman Tariq'
from auth.users where id = '55555555-5555-5555-5555-555555555555'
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
from auth.users where id = '77777777-7777-7777-7777-777777777777'
on conflict (id) do nothing;

insert into public.branch_staff (branch_id, user_id, role, status, full_name)
select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', u.id, v.role::public.clinic_staff_role, 'active', v.full_name
from (values
  ('77777777-7777-7777-7777-777777777777'::uuid, 'doctor', 'Dr. Hina Shah'),
  ('88888888-8888-8888-8888-888888888888'::uuid, 'nurse', 'Sadia Bibi'),
  ('99999999-9999-9999-9999-999999999999'::uuid, 'billing', 'Imran Ali')
) as v(id, role, full_name)
join auth.users u on u.id = v.id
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

-- Who pays, and where they live (the list's payer and city filters).
update public.patients p set payer = v.payer::public.patient_payer, city = v.city
from (values
  ('dddddddd-0000-0000-0000-000000000001'::uuid, 'sehat_card', 'Islamabad'),
  ('dddddddd-0000-0000-0000-000000000002'::uuid, 'self_pay', 'Karachi'),
  ('dddddddd-0000-0000-0000-000000000003'::uuid, 'state_life', 'Rawalpindi'),
  ('dddddddd-0000-0000-0000-000000000004'::uuid, 'jubilee', 'Lahore'),
  ('dddddddd-0000-0000-0000-000000000005'::uuid, 'self_pay', 'Islamabad'),
  ('22222222-2222-2222-2222-222222222222'::uuid, 'efu', 'Lahore')
) as v(id, payer, city)
where p.id = v.id and p.payer is null;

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
where u.id = '55555555-5555-5555-5555-555555555555'
  and not exists (
    select 1 from public.patient_assignments a
    where a.branch_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' and a.junior_doctor_user_id = u.id and a.patient_id = p.id
  );

-- ---- today's queue, re-created around the current time ----
-- Some were paid on days that are closed, which can't be changed (0057):
-- those guards are lifted until the closes are re-created below.
alter table public.invoices disable trigger invoices_keep_closed;
alter table public.invoice_payments disable trigger invoice_payments_keep_closed;
alter table public.day_closes disable trigger day_closes_keep;
delete from public.appointments where id::text like 'eeeeeeee-0000-0000-0000-%';

-- A visit four months ago with vitals, so the data check's "vitals older
-- than 90 days" has someone to show (Zubaida Khan).
insert into public.appointments (
  id, patient_id, subject_type, practitioner_id, branch_id,
  scheduled_start, scheduled_end, status, booked_by_user_id
) values
  ('eeeeeeee-0000-0000-0000-000000000103', 'dddddddd-0000-0000-0000-000000000003', 'self',
   '11111111-1111-1111-1111-111111111111', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
   date_trunc('hour', now()) - interval '120 days', date_trunc('hour', now()) - interval '120 days' + interval '20 minutes',
   'completed', '11111111-1111-1111-1111-111111111111');
-- And three before it, so her Vitals tab has a trend to draw. All older
-- than 90 days, so the data check still counts her.
insert into public.appointments (
  id, patient_id, subject_type, practitioner_id, branch_id,
  scheduled_start, scheduled_end, status, booked_by_user_id
)
select v.id, 'dddddddd-0000-0000-0000-000000000003', 'self',
  '11111111-1111-1111-1111-111111111111', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  date_trunc('hour', now()) - v.ago, date_trunc('hour', now()) - v.ago + interval '20 minutes',
  'completed', '11111111-1111-1111-1111-111111111111'
from (values
  ('eeeeeeee-0000-0000-0000-000000000105'::uuid, interval '300 days'),
  ('eeeeeeee-0000-0000-0000-000000000106', interval '240 days'),
  ('eeeeeeee-0000-0000-0000-000000000107', interval '180 days')
) as v(id, ago);
insert into public.vitals (
  appointment_id, systolic_mmhg, diastolic_mmhg, pulse_bpm, weight_kg, temperature_f,
  glucose_mg_dl, spo2_percent, recorded_by, created_at
)
select v.id, v.sys, v.dia, v.pulse, v.weight, v.temp, v.glucose, v.spo2,
  '11111111-1111-1111-1111-111111111111', now() - v.ago
from (values
  ('eeeeeeee-0000-0000-0000-000000000105'::uuid, 156, 96, 88, 73.8, 98.4, 192, 97, interval '300 days'),
  ('eeeeeeee-0000-0000-0000-000000000106', 152, 94, 86, 73.0, 98.6, 168, 96, interval '240 days'),
  ('eeeeeeee-0000-0000-0000-000000000107', 150, 95, 82, 72.2, 99.1, 174, 97, interval '180 days'),
  ('eeeeeeee-0000-0000-0000-000000000103', 148, 92, 84, 71.5, 98.6, 158, 94, interval '120 days')
) as v(id, sys, dia, pulse, weight, temp, glucose, spo2, ago);
-- Her own blood pressure target (under 130/80), unless one was set while testing.
update public.practice_patients
set vital_targets = '{"systolic": {"low": 90, "high": 129}, "diastolic": {"low": 60, "high": 79}}'
where patient_id = 'dddddddd-0000-0000-0000-000000000003' and family_member_id is null
  and vital_targets is null;

-- The rest of her record page: a later visit, and notes and prescriptions for both.
insert into public.appointments (
  id, patient_id, subject_type, practitioner_id, branch_id,
  scheduled_start, scheduled_end, status, reason, booked_by_user_id
) values
  ('eeeeeeee-0000-0000-0000-000000000104', 'dddddddd-0000-0000-0000-000000000003', 'self',
   '11111111-1111-1111-1111-111111111111', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
   date_trunc('hour', now()) - interval '45 days', date_trunc('hour', now()) - interval '45 days' + interval '20 minutes',
   'completed', 'Itching on both elbows', '11111111-1111-1111-1111-111111111111');
insert into public.clinical_notes (appointment_id, patient_id, practitioner_id, created_by, prescribed_by, diagnosis, notes, diagnosis_codes, pain_points, created_at, signed_at, signed_by)
select a.id, a.patient_id, a.practitioner_id, a.practitioner_id, a.practitioner_id, v.diagnosis, v.notes, v.codes::jsonb, v.pain::jsonb, a.scheduled_start + interval '15 minutes', a.scheduled_start + interval '20 minutes', a.practitioner_id
from (values
  ('eeeeeeee-0000-0000-0000-000000000103'::uuid, 'Hypertension', 'BP above target on two readings. Advised less salt and a 30 minute walk daily. Review in six weeks.',
   '[{"code": "I10", "title": "Essential (primary) hypertension"}]',
   '[{"site": "head", "score": 3, "types": ["throbbing"], "note": "Worse on waking"}, {"site": "right_knee", "score": 8, "types": ["aching", "swelling"], "note": "Worse on stairs"}]'),
  ('eeeeeeee-0000-0000-0000-000000000104', 'Plaque psoriasis', 'Scaly plaques on both elbows, no joint pain. Emollient twice daily, steroid ointment for two weeks.',
   '[{"code": "L400", "title": "Psoriasis vulgaris"}]',
   '[{"site": "right_knee", "score": 6, "types": ["aching"], "note": "Better with rest"}, {"site": "left_elbow", "score": 2, "types": ["burning"], "note": ""}]')
) as v(id, diagnosis, notes, codes, pain)
join public.appointments a on a.id = v.id;
insert into public.prescription_items (clinical_note_id, drug_name, dosage, frequency, duration, directions_ur, sort_order, created_at)
select n.id, v.drug, v.dosage, v.frequency, v.duration, v.directions_ur, v.sort_order, n.created_at + interval '2 minutes'
from (values
  ('eeeeeeee-0000-0000-0000-000000000103'::uuid, 'Amlodipine', '5 mg', 'Once daily', '90 days', 'دن میں ایک بار، 90 دن تک', 0),
  ('eeeeeeee-0000-0000-0000-000000000104', 'Betamethasone ointment', '0.05%', 'Twice daily', '14 days', 'دن میں دو بار متاثرہ جگہ پر لگائیں، 14 دن تک', 0),
  ('eeeeeeee-0000-0000-0000-000000000104', 'Cetirizine', '10 mg', 'At night', '10 days', 'رات کو، 10 دن تک', 1)
) as v(id, drug, dosage, frequency, duration, directions_ur, sort_order)
join public.clinical_notes n on n.appointment_id = v.id;
-- Only when nobody has filled it in, so changes made while testing stay.
insert into public.medical_summaries (patient_id, subject_type, blood_group, allergies, chronic_conditions, active_medications)
select 'dddddddd-0000-0000-0000-000000000003', 'self', 'B+', '{Penicillin}', '{Hypertension,Psoriasis}', '{"Amlodipine 5 mg, once daily"}'
where not exists (
  select 1 from public.medical_summaries
  where patient_id = 'dddddddd-0000-0000-0000-000000000003' and subject_type = 'self'
);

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
  -- still shows the whole queue on the Today page. The whole queue moves
  -- (it spans 100 minutes before to 60 after), rather than each booking
  -- being pinned to the edge of the day: that would put two of them on
  -- the same slot, which appointments_no_double_booking refuses.
  lateral (select least(greatest(slot.base, slot.day_start + interval '130 minutes'),
                        slot.day_start + interval '22 hours 20 minutes')
                  + make_interval(mins => demo.minutes) as start_at) t
-- A real booking made while testing may already hold one of these times:
-- skip that demo booking rather than double-book the doctor.
on conflict do nothing;

-- ---- visit types, breaks ----
-- Gulberg: in-clinic, video and audio, each at its own fee. Only when the
-- owner hasn't set up anything beyond in-clinic, so their own changes stay.
insert into public.practice_visit_types (practitioner_clinic_id, visit_type, fee)
select pc.id, v.visit_type::public.visit_type, v.fee
from public.practitioner_clinic pc
cross join (values ('in_clinic', 2500), ('video', 1500), ('audio', 1000)) as v (visit_type, fee)
where pc.practitioner_id = '11111111-1111-1111-1111-111111111111'
  and pc.branch_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  and not exists (
    select 1 from public.practice_visit_types x
    where x.practitioner_clinic_id = pc.id and x.visit_type <> 'in_clinic'
  )
on conflict do nothing;

-- DHA: a lunch & prayer break, Monday to Saturday. Not at Gulberg: the
-- booking e2e tests count its open slots.
update public.practitioner_clinic
set breaks = '[{"label": "Lunch & prayer break", "days": ["mon", "tue", "wed", "thu", "fri", "sat"], "start": "13:00", "end": "14:00"}]'
where practitioner_id = '11111111-1111-1111-1111-111111111111'
  and branch_id = 'cccccccc-0000-0000-0000-0000000000d5'
  and breaks = '[]'::jsonb;

-- One of today's bookings is a video visit.
update public.appointments
set visit_type = 'video', fee = 1500
where id = 'eeeeeeee-0000-0000-0000-000000000005';

-- Where today's checked-in patients are in the clinic (Today's queue board).
-- Two steps: the trigger stamps the stage change with now(), then the wait
-- is backdated so the board shows how long each has been there.
update public.appointments a set visit_stage = v.stage::public.visit_stage
from (values
  ('eeeeeeee-0000-0000-0000-000000000002'::uuid, 'with_doctor'),
  ('eeeeeeee-0000-0000-0000-000000000003'::uuid, 'ready')
) as v(id, stage)
where a.id = v.id and a.status = 'checked_in';
update public.appointments a set stage_changed_at = now() - make_interval(mins => v.minutes)
from (values
  ('eeeeeeee-0000-0000-0000-000000000002'::uuid, 12),
  ('eeeeeeee-0000-0000-0000-000000000003'::uuid, 34)
) as v(id, minutes)
where a.id = v.id and a.status = 'checked_in';

-- ---- the Schedule: a second doctor's column, and booking requests ----
-- Dr. Hina Shah also sees patients at Gulberg, so the day view has a column
-- each, and she has the front desk accept app bookings first (Working
-- hours), so the Pending requests card has something in it.
insert into public.practitioner_clinic (
  practitioner_id, branch_id, consultation_fee, slot_length_minutes,
  daily_patient_cap, timings, is_active, cancellation_window_hours, requires_approval
)
select id, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 2000, 30, null,
  '{"mon":[{"start":"10:00","end":"14:00"},{"start":"17:00","end":"20:00"}],
    "tue":[{"start":"10:00","end":"14:00"},{"start":"17:00","end":"20:00"}],
    "wed":[{"start":"10:00","end":"14:00"},{"start":"17:00","end":"20:00"}],
    "thu":[{"start":"10:00","end":"14:00"},{"start":"17:00","end":"20:00"}],
    "fri":[{"start":"10:00","end":"13:00"},{"start":"17:00","end":"20:00"}],
    "sat":[{"start":"10:00","end":"14:00"}],
    "sun":[{"start":"11:00","end":"14:00"}]}'::jsonb,
  true, 24, true
from auth.users where id = '77777777-7777-7777-7777-777777777777'
on conflict (practitioner_id, branch_id) do nothing;

-- Why some of today's queue are coming.
update public.appointments a set reason = v.reason
from (values
  ('eeeeeeee-0000-0000-0000-000000000002'::uuid, 'BP & diabetes review'),
  ('eeeeeeee-0000-0000-0000-000000000004'::uuid, 'Eczema follow-up'),
  ('eeeeeeee-0000-0000-0000-000000000005'::uuid, 'Acne review')
) as v(id, reason)
where a.id = v.id;

-- One of Dr. Hina's own visits today and two tomorrow, and two patients'
-- requests waiting for the front desk (tomorrow 11:30 and the day after at
-- 17:30, PKT).
insert into public.appointments (
  id, patient_id, practitioner_id, branch_id, scheduled_start, scheduled_end,
  status, reason, booked_by_user_id, fee
)
select v.id, v.patient_id, '77777777-7777-7777-7777-777777777777', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  v.start_at, v.start_at + interval '30 minutes', v.status::public.appointment_status, v.reason, v.booked_by, 2000
from (select (date_trunc('day', now() at time zone 'Asia/Karachi') at time zone 'Asia/Karachi') as day_start) d,
lateral (values
  ('eeeeeeee-0000-0000-0000-000000000009'::uuid, 'dddddddd-0000-0000-0000-000000000003'::uuid,
   d.day_start + interval '12 hours', 'booked', 'Psoriasis check', '33333333-3333-3333-3333-333333333333'::uuid),
  -- Bilal (bilal.ahmed@example.com) sees his as "Awaiting confirmation".
  ('eeeeeeee-0000-0000-0000-000000000010', '22222222-2222-2222-2222-222222222222',
   d.day_start + interval '1 day 11 hours 30 minutes', 'requested', 'Rash on both arms for a week', '22222222-2222-2222-2222-222222222222'),
  -- The demo patients have no sign-in of their own.
  ('eeeeeeee-0000-0000-0000-000000000011', 'dddddddd-0000-0000-0000-000000000005',
   d.day_start + interval '2 days 17 hours 30 minutes', 'requested', 'Hair fall since September', null),
  ('eeeeeeee-0000-0000-0000-000000000012', 'dddddddd-0000-0000-0000-000000000004',
   d.day_start + interval '1 day 12 hours', 'booked', 'Acne treatment review', '33333333-3333-3333-3333-333333333333'),
  ('eeeeeeee-0000-0000-0000-000000000013', 'dddddddd-0000-0000-0000-000000000001',
   d.day_start + interval '1 day 12 hours 30 minutes', 'booked', 'Foot ulcer dressing', '33333333-3333-3333-3333-333333333333')
) as v(id, patient_id, start_at, status, reason, booked_by)
on conflict do nothing;

-- ---- Doctors' status on Today ----
-- Each start: a doctor with a patient in is in a consult, Dr. Hina is
-- running 20 minutes late (nobody texted yet), everyone else is available.
update public.practitioner_clinic pc set
  status = case
    when pc.practitioner_id = '77777777-7777-7777-7777-777777777777' then 'running_late'::public.doctor_status
    when exists (
      select 1 from public.appointments a
      where a.practitioner_id = pc.practitioner_id and a.branch_id = pc.branch_id
        and a.visit_stage = 'with_doctor'
    ) then 'in_consult'::public.doctor_status
    else 'available'::public.doctor_status
  end,
  status_minutes = case when pc.practitioner_id = '77777777-7777-7777-7777-777777777777' then 20 end,
  status_changed_at = now() - interval '12 minutes',
  delay_notified_at = null,
  delay_notified_minutes = null
where pc.practitioner_id in ('11111111-1111-1111-1111-111111111111', '77777777-7777-7777-7777-777777777777');

-- ---- medicines and check-ins (0050) ----
-- Zubaida's list at the practice, with a month of check-ins: Amlodipine
-- about 90% taken, Metformin's night dose often missed (about 70%), one
-- stopped and one finished course. Bilal's own and his son's, for the
-- patient's Home (nothing checked off today). Re-created on every run.
insert into public.family_members (id, patient_id, full_name, relationship, dob, gender) values
  ('ffffffff-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'Ayaan Ahmed', 'son', '2018-04-02', 'male')
on conflict (id) do nothing;
delete from public.medications where id::text like 'acacacac-0000-0000-0000-%';
insert into public.medications (
  id, organisation_id, branch_id, patient_id, family_member_id, drug_name, dose, frequency,
  times_per_day, timing, start_date, end_date, added_by, created_at, stopped_at, stopped_by, stop_reason
)
select v.id::uuid, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  v.patient_id::uuid, v.family_member_id::uuid, v.drug, v.dose, v.frequency::public.medication_frequency,
  v.times, v.timing::public.medication_timing,
  (now() at time zone 'Asia/Karachi')::date - v.started, (now() at time zone 'Asia/Karachi')::date - v.ended,
  '11111111-1111-1111-1111-111111111111', now() - make_interval(days => v.started),
  case when v.stopped is not null then now() - make_interval(days => v.stopped) end,
  case when v.stopped is not null then '11111111-1111-1111-1111-111111111111'::uuid end,
  v.reason
from (values
  ('acacacac-0000-0000-0000-000000000001', 'dddddddd-0000-0000-0000-000000000003', null, 'Amlodipine 5 mg', '1 tablet', 'daily', 1, 'after_meal', 120, null::int, null::int, null),
  ('acacacac-0000-0000-0000-000000000002', 'dddddddd-0000-0000-0000-000000000003', null, 'Metformin 500 mg', '1 tablet', 'daily', 2, 'after_meal', 60, null, null, null),
  ('acacacac-0000-0000-0000-000000000003', 'dddddddd-0000-0000-0000-000000000003', null, 'Paracetamol 500 mg', '2 tablets', 'as_needed', null, null, 30, null, null, null),
  ('acacacac-0000-0000-0000-000000000004', 'dddddddd-0000-0000-0000-000000000003', null, 'Cetirizine 10 mg', '1 tablet', 'daily', 1, 'bedtime', 45, 36, null, null),
  ('acacacac-0000-0000-0000-000000000005', 'dddddddd-0000-0000-0000-000000000003', null, 'Ibuprofen 400 mg', '1 tablet', 'daily', 2, 'with_meal', 90, null, 70, 'Stomach upset'),
  ('acacacac-0000-0000-0000-000000000006', '22222222-2222-2222-2222-222222222222', null, 'Atorvastatin 20 mg', '1 tablet', 'daily', 1, 'bedtime', 25, null, null, null),
  ('acacacac-0000-0000-0000-000000000007', '22222222-2222-2222-2222-222222222222', null, 'Omeprazole 20 mg', '1 capsule', 'daily', 2, 'before_meal', 10, null, null, null),
  ('acacacac-0000-0000-0000-000000000008', '22222222-2222-2222-2222-222222222222', 'ffffffff-0000-0000-0000-000000000002', 'Salbutamol inhaler', '2 puffs', 'as_needed', null, null, 40, null, null, null),
  ('acacacac-0000-0000-0000-000000000009', '22222222-2222-2222-2222-222222222222', 'ffffffff-0000-0000-0000-000000000002', 'Vitamin D drops', '400 IU', 'daily', 1, 'with_meal', 14, null, null, null)
) as v(id, patient_id, family_member_id, drug, dose, frequency, times, timing, started, ended, stopped, reason);
insert into public.medication_doses (medication_id, due_on, slot, taken_at)
select v.id::uuid, d::date, v.slot, d::date + time '08:00' + make_interval(hours => (v.slot - 1) * 12) - interval '5 hours'
from (values
  -- every 10th day missed
  ('acacacac-0000-0000-0000-000000000001', 1, 40, 10),
  ('acacacac-0000-0000-0000-000000000002', 1, 40, 1000),
  -- the night dose taken about every other day
  ('acacacac-0000-0000-0000-000000000002', 2, 40, 2),
  ('acacacac-0000-0000-0000-000000000006', 1, 20, 7),
  ('acacacac-0000-0000-0000-000000000007', 1, 9, 4),
  ('acacacac-0000-0000-0000-000000000007', 2, 9, 3),
  ('acacacac-0000-0000-0000-000000000009', 1, 12, 1000)
) as v(id, slot, back, miss),
generate_series((now() at time zone 'Asia/Karachi')::date - v.back, (now() at time zone 'Asia/Karachi')::date - 1, interval '1 day') as d
where (extract(doy from d)::int % v.miss) <> 0;

-- ---- billing (0053): the practice's price list, discounts and payer cover ----
-- The prototype's. Added where missing, so changes made while testing stay.
insert into public.billable_services (organisation_id, name, category, price)
select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', v.name, v.category::public.service_category, v.price
from (values
  ('ECG', 'procedure', 800),
  ('BP & sugar check', 'procedure', 200),
  ('Injection (IM)', 'procedure', 300),
  ('Nebulisation', 'procedure', 400),
  ('Wound dressing', 'procedure', 500),
  ('CBC — Chughtai Lab', 'lab', 950),
  ('Ultrasound (OB)', 'imaging', 2500),
  ('Medical certificate', 'other', 500)
) as v(name, category, price)
on conflict do nothing;
insert into public.discount_presets (organisation_id, name, percent)
select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', v.name, v.percent
from (values ('Senior citizen', 10), ('Welfare / Zakat', 50), ('Staff family', 100)) as v(name, percent)
on conflict do nothing;
-- Sehat Card pays for the consultation and lab tests; the insurers 80% of
-- the consultation. Only when the owner hasn't set any.
insert into public.payer_cover_rules (organisation_id, payer, category, percent)
select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', v.payer::public.patient_payer, v.category::public.service_category, v.percent
from (values
  ('sehat_card', 'consultation', 100),
  ('sehat_card', 'lab', 100),
  ('state_life', 'consultation', 80),
  ('jubilee', 'consultation', 80),
  ('efu', 'consultation', 80),
  ('adamjee', 'consultation', 80)
) as v(payer, category, percent)
where not exists (
  select 1 from public.payer_cover_rules r where r.organisation_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
);

-- ---- payments and insurance claims (0054): past visits billed to payers ----
-- Re-created with the visits (they're eeeeeeee-...-02xx, cleared above): a
-- claim at each stage, with its history, and the patient's share paid by
-- cash, card (with the POS approval code) or JazzCash, or billed to the payer.
insert into public.appointments (
  id, patient_id, subject_type, practitioner_id, branch_id,
  scheduled_start, scheduled_end, status, fee, booked_by_user_id
)
select v.id, v.patient_id, 'self', '11111111-1111-1111-1111-111111111111', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  date_trunc('hour', now()) - v.ago, date_trunc('hour', now()) - v.ago + interval '20 minutes',
  'completed', 2500, '11111111-1111-1111-1111-111111111111'
from (values
  ('eeeeeeee-0000-0000-0000-000000000201'::uuid, 'dddddddd-0000-0000-0000-000000000004'::uuid, interval '25 days'),
  ('eeeeeeee-0000-0000-0000-000000000202', 'dddddddd-0000-0000-0000-000000000005', interval '12 days'),
  ('eeeeeeee-0000-0000-0000-000000000203', 'dddddddd-0000-0000-0000-000000000002', interval '6 days'),
  ('eeeeeeee-0000-0000-0000-000000000204', 'dddddddd-0000-0000-0000-000000000001', interval '3 days'),
  ('eeeeeeee-0000-0000-0000-000000000205', 'dddddddd-0000-0000-0000-000000000003', interval '40 days')
) as v(id, patient_id, ago);

with claim (id, payer, cover, paid_with, reference, billed, status, approved, payer_ref) as (values
  ('eeeeeeee-0000-0000-0000-000000000201'::uuid, 'state_life', 80, 'cash', null, false, 'paid', 2000, 'SL-448190'),
  ('eeeeeeee-0000-0000-0000-000000000202', 'jubilee', 80, 'card', '004417', false, 'query_raised', null, null),
  ('eeeeeeee-0000-0000-0000-000000000203', 'sehat_card', 100, null, null, false, 'in_review', null, 'SC-2291-77'),
  ('eeeeeeee-0000-0000-0000-000000000204', 'efu', 80, null, null, true, 'submitted', null, null),
  ('eeeeeeee-0000-0000-0000-000000000205', 'adamjee', 80, 'jazzcash', 'JC-5E0A1C99D2F04B17', false, 'rejected', null, null)
),
invoice as (
  insert into public.invoices (organisation_id, branch_id, appointment_id, payer, created_by, created_at, updated_at)
  select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', a.branch_id, a.id, claim.payer::public.patient_payer,
    '11111111-1111-1111-1111-111111111111', a.scheduled_start, a.scheduled_end
  from claim join public.appointments a on a.id = claim.id
  returning id, appointment_id, created_at
),
fee as (
  insert into public.invoice_items (invoice_id, is_visit_fee, description, category, price, cover_percent, added_by, created_at)
  select invoice.id, true, p.full_name, 'consultation', 2500, claim.cover,
    '11111111-1111-1111-1111-111111111111', invoice.created_at
  from invoice
  join claim on claim.id = invoice.appointment_id
  join public.practitioners p on p.id = '11111111-1111-1111-1111-111111111111'
),
payment as (
  insert into public.invoice_payments (organisation_id, invoice_id, amount, method, cash_received, reference, received_by, received_at)
  select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', invoice.id, 2500 - 25 * claim.cover, claim.paid_with::public.payment_method,
    case when claim.paid_with = 'cash' then 1000 end, claim.reference,
    '99999999-9999-9999-9999-999999999999', invoice.created_at + interval '25 minutes'
  from invoice join claim on claim.id = invoice.appointment_id
  where claim.paid_with is not null
)
insert into public.insurance_claims (
  organisation_id, branch_id, invoice_id, payer, amount, status, approved_amount, payer_reference,
  created_by, created_at, updated_at
)
select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', invoice.id,
  claim.payer::public.patient_payer, case when claim.billed then 2500 else 25 * claim.cover end,
  claim.status::public.claim_status, claim.approved, claim.payer_ref,
  '99999999-9999-9999-9999-999999999999', invoice.created_at + interval '25 minutes', now() - interval '1 day'
from invoice join claim on claim.id = invoice.appointment_id;

insert into public.insurance_claim_events (claim_id, status, note, created_by, created_at)
select c.id, v.status::public.claim_status, v.note, '99999999-9999-9999-9999-999999999999', c.created_at + v.after
from (values
  ('eeeeeeee-0000-0000-0000-000000000201'::uuid, 'submitted', null, interval '0'),
  ('eeeeeeee-0000-0000-0000-000000000201', 'in_review', null, interval '2 days'),
  ('eeeeeeee-0000-0000-0000-000000000201', 'approved', null, interval '9 days'),
  ('eeeeeeee-0000-0000-0000-000000000201', 'paid', 'Paid with the month''s State Life settlement', interval '18 days'),
  ('eeeeeeee-0000-0000-0000-000000000202', 'submitted', null, interval '0'),
  ('eeeeeeee-0000-0000-0000-000000000202', 'query_raised', 'Jubilee asked for a copy of the prescription', interval '5 days'),
  ('eeeeeeee-0000-0000-0000-000000000203', 'submitted', null, interval '0'),
  ('eeeeeeee-0000-0000-0000-000000000203', 'in_review', null, interval '1 day'),
  ('eeeeeeee-0000-0000-0000-000000000204', 'submitted', 'Patient''s share billed to EFU at the desk', interval '0'),
  ('eeeeeeee-0000-0000-0000-000000000205', 'submitted', null, interval '0'),
  ('eeeeeeee-0000-0000-0000-000000000205', 'rejected', 'Policy had lapsed before the visit', interval '14 days')
) as v(appointment_id, status, note, after)
join public.invoices i on i.appointment_id = v.appointment_id
join public.insurance_claims c on c.invoice_id = i.id;

-- ---- note templates (0059) ----
insert into public.note_templates (organisation_id, name, notes, diagnosis, diagnosis_codes, history, created_by) values
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Eczema follow-up',
   E'Skin: dry, scaly patches. No weeping or signs of infection.\nAdvised emollient twice daily and lukewarm baths. Review in four weeks.',
   'Atopic eczema', '[{"code": "L209", "title": "Atopic dermatitis, unspecified"}]', '{"symptoms": ["rash", "itching"], "onset": "gradual", "timing": ["intermittent"]}', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Blood pressure review',
   E'Chest clear. Heart sounds normal. No ankle swelling.\nAdvised less salt and 30 minutes of walking a day.',
   'Hypertension', '[{"code": "I10", "title": "Essential (primary) hypertension"}]', '{"symptoms": ["headache"], "onset": "gradual", "timing": ["morning"]}', '11111111-1111-1111-1111-111111111111')
on conflict do nothing;

-- ---- NTN and day close (0055) ----
-- Only when the owner hasn't set them.
insert into public.practice_billing_details (organisation_id, ntn)
values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '1234567-8')
on conflict do nothing;
insert into public.branch_cash_drawers (branch_id, opening_float)
values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 5000), ('cccccccc-0000-0000-0000-0000000000d5', 3000)
on conflict do nothing;
-- Today opens again if it was closed while testing. The two past days with
-- payments in the last month are closed: one balanced, one Rs 500 short.
delete from public.day_closes
where id::text like 'eeeeeeee-0000-0000-0000-%'
  or (branch_id in ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'cccccccc-0000-0000-0000-0000000000d5')
    and business_date = (now() at time zone 'Asia/Karachi')::date);
insert into public.day_closes (
  id, organisation_id, branch_id, business_date, opening_float, cash_payments, counted_cash, note, closed_by, closed_at
)
select v.id, i.organisation_id, i.branch_id, d.day, 5000, v.cash, v.counted, v.note,
  '99999999-9999-9999-9999-999999999999', (d.day + time '21:10') at time zone 'Asia/Karachi'
from (values
  ('eeeeeeee-0000-0000-0000-000000000301'::uuid, 'eeeeeeee-0000-0000-0000-000000000201'::uuid, 500, 5500, null),
  ('eeeeeeee-0000-0000-0000-000000000302', 'eeeeeeee-0000-0000-0000-000000000202', 0, 4500, 'Rs 500 short: change given twice to token A-012')
) as v(id, appointment_id, cash, counted, note)
join public.invoices i on i.appointment_id = v.appointment_id
join public.invoice_payments p on p.invoice_id = i.id
cross join lateral (select (p.received_at at time zone 'Asia/Karachi')::date as day) d
on conflict do nothing;

alter table public.invoices enable trigger invoices_keep_closed;
alter table public.invoice_payments enable trigger invoice_payments_keep_closed;
alter table public.day_closes enable trigger day_closes_keep;

-- ---- the ledger (0056): the visits, payments, claims and closes above ----
-- What an earlier run posted about rows since re-created goes first. The
-- books refuse that, so their guard is lifted for it.
alter table public.ledger_transactions disable trigger ledger_transactions_keep;
delete from public.ledger_transactions t
where t.organisation_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  and (
    t.source_id::text like 'eeeeeeee-%'
    or not case t.kind
      when 'payment' then exists (select 1 from public.invoice_payments p where p.id = t.source_id)
      when 'visit' then exists (select 1 from public.invoices i where i.id = t.source_id)
      when 'claim' then exists (select 1 from public.insurance_claim_events e where e.id = t.source_id)
      when 'day_close' then exists (select 1 from public.day_closes d where d.id = t.source_id)
      when 'day_reopen' then exists (select 1 from public.day_closes d where d.id = t.source_id)
      when 'refund' then exists (select 1 from public.invoice_refunds r where r.id = t.source_id)
      else true
    end
  );
alter table public.ledger_transactions enable trigger ledger_transactions_keep;
select public.ledger_catch_up();

-- ---- co-sign queue and alert rules (0062) ----
-- Yesterday Dr. Usman saw Imran Qureshi, who is allergic to amoxicillin, and
-- prescribed it: waiting for the owner, who should send it back.
insert into public.medical_summaries (patient_id, subject_type, blood_group, allergies, chronic_conditions, active_medications)
select 'dddddddd-0000-0000-0000-000000000001', 'self', 'O+', '{Amoxicillin}', '{}', '{}'
where not exists (
  select 1 from public.medical_summaries
  where patient_id = 'dddddddd-0000-0000-0000-000000000001' and subject_type = 'self'
);
insert into public.appointments (
  id, patient_id, subject_type, practitioner_id, branch_id,
  scheduled_start, scheduled_end, status, reason, booked_by_user_id
) values
  ('eeeeeeee-0000-0000-0000-000000000120', 'dddddddd-0000-0000-0000-000000000001', 'self',
   '11111111-1111-1111-1111-111111111111', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
   date_trunc('hour', now()) - interval '1 day', date_trunc('hour', now()) - interval '1 day' + interval '20 minutes',
   'completed', 'Sore throat and fever', '11111111-1111-1111-1111-111111111111')
on conflict do nothing;
insert into public.clinical_notes (
  appointment_id, patient_id, practitioner_id, created_by, prescribed_by, prescription_awaiting_cosign,
  diagnosis, notes, diagnosis_codes, created_at
)
select a.id, a.patient_id, a.practitioner_id, '55555555-5555-5555-5555-555555555555', '55555555-5555-5555-5555-555555555555', true,
  'Acute tonsillitis', 'Fever for two days, tonsils red with pus. No difficulty breathing.',
  '[{"code": "J039", "title": "Acute tonsillitis, unspecified"}]', a.scheduled_start + interval '15 minutes'
from public.appointments a where a.id = 'eeeeeeee-0000-0000-0000-000000000120';
insert into public.prescription_items (clinical_note_id, drug_name, dosage, frequency, duration, directions_ur, sort_order)
select n.id, v.drug, v.dosage, v.frequency, v.duration, v.directions_ur, v.sort_order
from public.clinical_notes n
cross join (values
  ('Amoxicillin', '500 mg', 'Three times a day', '7 days', 'دن میں تین بار، 7 دن تک', 0),
  ('Paracetamol', '500 mg', 'When needed', '3 days', 'ضرورت پڑنے پر، 3 دن تک', 1)
) as v(drug, dosage, frequency, duration, directions_ur, sort_order)
where n.appointment_id = 'eeeeeeee-0000-0000-0000-000000000120';

-- Alert rules, only when the owner hasn't set any.
insert into public.alert_rules (organisation_id, kind, measure, direction, checks, adults_only, threshold, days)
select 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', v.kind, v.measure, v.direction, v.checks, v.adults_only, v.threshold, v.days
from (values
  ('reading', 'systolic', 'above', 2, true, 160, null::int),
  ('reading', 'spo2', 'below', 1, false, 92, null),
  ('weight_gain', null, null, null::int, null::boolean, 2, 7),
  ('missed_doses', null, null, null, null, null, 3)
) as v(kind, measure, direction, checks, adults_only, threshold, days)
where not exists (select 1 from public.alert_rules where organisation_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');

-- Tasks at Gulberg, between the demo staff, around today.
delete from public.tasks where id::text like 'adadadad-0000-0000-0000-%';
insert into public.tasks (id, branch_id, title, details, priority, due_on, assigned_to, patient_id, created_by, done_at, done_by)
select v.id::uuid, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', v.title, v.details, v.priority,
  (now() at time zone 'Asia/Karachi')::date + v.due, v.assigned_to::uuid, v.patient_id::uuid, v.created_by::uuid,
  case when v.done then now() end, case when v.done then v.assigned_to::uuid end
from (values
  ('adadadad-0000-0000-0000-000000000001', 'Review Zubaida Khan''s home blood pressure', 'Readings since her last visit. Change the amlodipine if it is still over target.', 'high', 0,
   '11111111-1111-1111-1111-111111111111', 'dddddddd-0000-0000-0000-000000000003', '88888888-8888-8888-8888-888888888888', false),
  ('adadadad-0000-0000-0000-000000000002', 'Approve next month''s rota', null, 'medium', -1,
   '11111111-1111-1111-1111-111111111111', null, '11111111-1111-1111-1111-111111111111', false),
  ('adadadad-0000-0000-0000-000000000003', 'Check the new price list', null, 'low', 0,
   '11111111-1111-1111-1111-111111111111', null, '33333333-3333-3333-3333-333333333333', true),
  ('adadadad-0000-0000-0000-000000000004', 'Call Bilal Ahmed about his patch test', 'Ask whether the redness has gone.', 'medium', 1,
   '88888888-8888-8888-8888-888888888888', '22222222-2222-2222-2222-222222222222', '77777777-7777-7777-7777-777777777777', false),
  ('adadadad-0000-0000-0000-000000000005', 'Chase last month''s unpaid claims', null, 'high', 2,
   '99999999-9999-9999-9999-999999999999', null, '11111111-1111-1111-1111-111111111111', false)
) as v(id, title, details, priority, due, assigned_to, patient_id, created_by, done);

-- Lab reports typed in from printouts (0069): Bilal's, with two values over
-- the lab's range, and his son's, all in range. Re-created on every run.
delete from public.lab_reports where id::text like 'aeaeaeae-0000-0000-0000-%';
insert into public.lab_reports (id, organisation_id, branch_id, patient_id, family_member_id, test_name, lab_name, reported_on, note, created_by)
select v.id::uuid, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  '22222222-2222-2222-2222-222222222222', v.family_member_id::uuid, v.test_name, 'Demo Diagnostics',
  (now() at time zone 'Asia/Karachi')::date - v.ago, v.note, '11111111-1111-1111-1111-111111111111'
from (values
  ('aeaeaeae-0000-0000-0000-000000000001', null, 'Lipid profile', 3,
   'Your LDL is still above where I would like it. Keep taking the atorvastatin at night, and we will repeat this test in three months.'),
  ('aeaeaeae-0000-0000-0000-000000000002', 'ffffffff-0000-0000-0000-000000000002', 'Complete blood count (CBC)', 20, null)
) as v(id, family_member_id, test_name, ago, note);
insert into public.lab_results (report_id, sort_order, section, analyte, name, value, unit, ref_low, ref_high)
select v.report_id::uuid, v.sort_order, v.section, v.analyte, v.name, v.value, v.unit, v.ref_low, v.ref_high
from (values
  ('aeaeaeae-0000-0000-0000-000000000001', 0, 'Lipid profile', 'total_cholesterol', 'Total cholesterol', '214', 'mg/dL', null::float8, 200::float8),
  ('aeaeaeae-0000-0000-0000-000000000001', 1, 'Lipid profile', 'ldl', 'LDL cholesterol', '142', 'mg/dL', null, 100),
  ('aeaeaeae-0000-0000-0000-000000000001', 2, 'Lipid profile', 'hdl', 'HDL cholesterol', '48', 'mg/dL', 40, 60),
  ('aeaeaeae-0000-0000-0000-000000000001', 3, 'Lipid profile', 'triglycerides', 'Triglycerides', '138', 'mg/dL', null, 150),
  ('aeaeaeae-0000-0000-0000-000000000002', 0, 'Complete blood count (CBC)', 'hemoglobin', 'Haemoglobin (Hb)', '12.4', 'g/dL', 11.5, 15.5),
  ('aeaeaeae-0000-0000-0000-000000000002', 1, 'Complete blood count (CBC)', 'platelets', 'Platelets', '310', '10^3/µL', 150, 450)
) as v(report_id, sort_order, section, analyte, name, value, unit, ref_low, ref_high);

-- Bilal has counted two medicines today: one is running low.
insert into public.medication_supplies (medication_id, account_id, units_left, units_per_dose, counted_on, doses_left_that_day)
values
  ('acacacac-0000-0000-0000-000000000006', '22222222-2222-2222-2222-222222222222', 24, 1, (now() at time zone 'Asia/Karachi')::date, 1),
  ('acacacac-0000-0000-0000-000000000007', '22222222-2222-2222-2222-222222222222', 6, 1, (now() at time zone 'Asia/Karachi')::date, 2);
