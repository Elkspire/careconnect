-- What a patient tells the doctor before a visit: one form per appointment,
-- replaced when they send it again. Symptoms are codes (shared-types
-- PRE_VISIT_SYMPTOM); which of them are red flags is worked out when read.

create table pre_visit_forms (
  appointment_id uuid primary key references appointments (id) on delete cascade,
  symptoms text[] not null default '{}',
  other_symptoms text check (char_length(other_symptoms) <= 300),
  seen_before boolean not null,
  discuss text check (char_length(discuss) <= 500),
  long_term_conditions text check (char_length(long_term_conditions) <= 500),
  medicines text check (char_length(medicines) <= 1000),
  allergies text check (char_length(allergies) <= 500),
  submitted_at timestamptz not null default now(),
  check (cardinality(symptoms) > 0 or other_symptoms is not null)
);

-- Only the API reads or writes it.
alter table pre_visit_forms enable row level security;
