-- Local dev seed: one verified doctor with one clinic, one specialty,
-- one receptionist, and one patient — enough to smoke-test M1 through M5.
-- Fixed UUIDs so scripts/tests can reference them directly.
--
-- Accounts sign in by email and password (see below); patients' mobiles
-- are contact numbers on public.patients.phone, in E.164 ("+92...").
--
-- Run automatically by `supabase db reset`, or manually via:
--   psql "$DATABASE_URL" -f supabase/seed/seed.sql

-- ---- auth.users (local dev only: email + password, pre-confirmed) ----
-- Every seeded and demo account signs in with password "careconnect123"
-- (supabase/seed/demo.sql repeats this list for databases seeded before
-- sign-in moved from phone to email).

-- confirmation_token/recovery_token/email_change_token_new/email_change
-- default to NULL at the schema level, but GoTrue's own Go SQL driver does
-- a direct string Scan on them and errors on NULL ("converting NULL to
-- string is unsupported") the moment it looks up the user. Every other
-- *_token/*_change column already defaults to '' at the schema level; only
-- these four need to be set explicitly.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
  is_sso_user, is_anonymous,
  confirmation_token, recovery_token, email_change_token_new, email_change
)
select
  '00000000-0000-0000-0000-000000000000', v.id, 'authenticated', 'authenticated',
  v.email, extensions.crypt('careconnect123', extensions.gen_salt('bf')), now(),
  now(), now(), '{"provider":"email","providers":["email"]}', '{}',
  false, false,
  '', '', '', ''
from (values
  ('11111111-1111-1111-1111-111111111111'::uuid, 'ayesha.khan@example.com'),
  ('22222222-2222-2222-2222-222222222222'::uuid, 'bilal.ahmed@example.com'),
  ('33333333-3333-3333-3333-333333333333'::uuid, 'nadia.hussain@example.com')
) as v(id, email)
on conflict (id) do nothing;

-- Password sign-in needs an email identity for each account.
insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select u.id::text, u.id,
       jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
       'email', now(), now(), now()
from auth.users u
where u.id in (
  '11111111-1111-1111-1111-111111111111',
  '22222222-2222-2222-2222-222222222222',
  '33333333-3333-3333-3333-333333333333'
)
on conflict (provider_id, provider) do nothing;

-- ---- domain rows ----

insert into public.practitioners (
  id, slug, full_name, gender, practitioner_type, council_registration_no,
  verification_status, verified_at, bio, languages
) values (
  '11111111-1111-1111-1111-111111111111',
  'dr-ayesha-khan',
  'Dr. Ayesha Khan', 'female', 'doctor', 'PMDC-12345',
  'verified', now(), 'Consultant dermatologist, 12 years experience.',
  array['en', 'ur']
)
on conflict (id) do nothing;

insert into public.patients (id, full_name, gender, preferred_language, phone)
values (
  '22222222-2222-2222-2222-222222222222',
  'Bilal Ahmed', 'male', 'en', '+923007654321'
)
on conflict (id) do nothing;

insert into public.specialties (id, name_en, name_ur, practitioner_type, slug)
values (
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  'Dermatology', 'جلد کے امراض', 'doctor', 'dermatology'
)
on conflict (id) do nothing;

insert into public.practitioner_specialties (practitioner_id, specialty_id)
values (
  '11111111-1111-1111-1111-111111111111',
  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
)
on conflict do nothing;

-- The practice (organisation) and its first branch. Same id for both, as
-- 0027_organisations.sql does for clinics that existed before organisations.
insert into public.organisations (id, type, name, slug, owner_practitioner_id)
values (
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'clinic', 'Khan Skin Clinic',
  'khan-skin-clinic', '11111111-1111-1111-1111-111111111111'
)
on conflict (id) do nothing;

insert into public.branches (
  id, organisation_id, slug, name, city, area, address, phone
) values (
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  'khan-skin-clinic-gulberg',
  'Khan Skin Clinic', 'Lahore', 'Gulberg', '12 Main Boulevard, Gulberg III, Lahore',
  '+924235123456'
)
on conflict (id) do nothing;

insert into public.practitioner_clinic (
  practitioner_id, branch_id, consultation_fee, slot_length_minutes,
  daily_patient_cap, timings, is_active, cancellation_window_hours
) values (
  '11111111-1111-1111-1111-111111111111',
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  2500, 20, 40,
  -- Wide 08:00-22:00 PKT window every day of the week (rather than a
  -- realistic evening-only clinic schedule) so local dev/QA always finds
  -- open slots "today" regardless of what time of day someone is testing
  -- the booking flow — availability.ts filters out anything already past
  -- "now", so a narrow window can look empty for hours at a stretch.
  '{
    "mon": [{"start":"08:00","end":"22:00"}],
    "tue": [{"start":"08:00","end":"22:00"}],
    "wed": [{"start":"08:00","end":"22:00"}],
    "thu": [{"start":"08:00","end":"22:00"}],
    "fri": [{"start":"08:00","end":"22:00"}],
    "sat": [{"start":"08:00","end":"22:00"}],
    "sun": [{"start":"08:00","end":"22:00"}]
  }'::jsonb,
  true,
  -- Real clinics default to 24h (see 0002_cancellation_window.sql), but that
  -- makes almost every near-term test booking uncancellable in local
  -- dev/QA — shrunk to 1h here so the cancel flow is actually testable
  -- without needing to book several days out. Local seed data only, not a
  -- change to the real default or to booking.service.ts's enforcement.
  1
)
on conflict (practitioner_id, branch_id) do nothing;

insert into public.branch_staff (branch_id, user_id, role, status)
values (
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  '11111111-1111-1111-1111-111111111111',
  'owner', 'active'
)
on conflict (branch_id, user_id) do nothing;

-- Clinical records start switched off for a receptionist
-- (ROLE_PERMISSION_OFF_BY_DEFAULT); the owner can turn them on.
insert into public.branch_staff (branch_id, user_id, role, status, revoked_permissions)
values (
  'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
  '33333333-3333-3333-3333-333333333333',
  'receptionist', 'active', '{viewRecords}'
)
on conflict (branch_id, user_id) do nothing;
