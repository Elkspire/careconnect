-- The patient's side: lab results with their reference ranges, how much of a
-- medicine is left, an emergency contact, and what to be messaged about.

-- A lab report typed in from the lab's own printout. Ranges are the lab's,
-- never ours: labs differ, and so do ranges by age and sex.
create table lab_reports (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references organisations (id) on delete cascade,
  -- The branch that added it; staff names are looked up there.
  branch_id uuid references branches (id) on delete set null,
  patient_id uuid not null references patients (id) on delete cascade,
  family_member_id uuid references family_members (id) on delete cascade,
  test_name text not null,
  lab_name text,
  reported_on date not null,
  -- From the clinic to the patient.
  note text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index lab_reports_subject_idx on lab_reports (patient_id, family_member_id);
create index lab_reports_organisation_idx on lab_reports (organisation_id);

create table lab_results (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references lab_reports (id) on delete cascade,
  sort_order smallint not null,
  -- The heading it's under on the printout, e.g. "Liver function".
  section text,
  -- One of LAB_ANALYTES, for the plain-language note; null for anything else.
  analyte text,
  name text not null,
  -- As printed: "13.2", "Negative", "<5".
  value text not null,
  unit text,
  ref_low double precision,
  ref_high double precision,
  -- A range that isn't two numbers, e.g. "Negative".
  ref_text text,
  -- Ticked by staff, for a value the range can't be worked out for.
  abnormal boolean not null default false,
  constraint lab_results_range check (ref_low is null or ref_high is null or ref_low <= ref_high)
);
create index lab_results_report_idx on lab_results (report_id, sort_order);

-- How much of a medicine the patient had when they last counted. What's left
-- now is worked out from the schedule.
create table medication_supplies (
  medication_id uuid primary key references medications (id) on delete cascade,
  -- Who counted, and so who is reminded.
  account_id uuid not null references auth.users (id) on delete cascade,
  units_left numeric(6, 1) not null check (units_left >= 0),
  units_per_dose numeric(4, 1) not null check (units_per_dose > 0),
  counted_on date not null,
  -- That day's doses still to come when they counted.
  doses_left_that_day smallint not null check (doses_left_that_day >= 0),
  -- One reminder per count.
  reminded_at timestamptz
);
create index medication_supplies_account_idx on medication_supplies (account_id);

alter table patients
  add column emergency_contact_name text,
  add column emergency_contact_phone text,
  add constraint patients_emergency_contact
    check ((emergency_contact_name is null) = (emergency_contact_phone is null));

-- No row: everything on, no quiet hours.
create table notification_preferences (
  user_id uuid primary key references auth.users (id) on delete cascade,
  appointment_reminders boolean not null default true,
  medicine_reminders boolean not null default true,
  lab_results boolean not null default true,
  sms boolean not null default true,
  whatsapp boolean not null default true,
  email boolean not null default true,
  quiet_start time,
  quiet_end time,
  updated_at timestamptz not null default now(),
  constraint notification_preferences_channel check (sms or whatsapp or email),
  constraint notification_preferences_quiet check (
    (quiet_start is null) = (quiet_end is null) and (quiet_start is null or quiet_start <> quiet_end)
  )
);

-- Only the API reads or writes these.
alter table lab_reports enable row level security;
alter table lab_results enable row level security;
alter table medication_supplies enable row level security;
alter table notification_preferences enable row level security;
