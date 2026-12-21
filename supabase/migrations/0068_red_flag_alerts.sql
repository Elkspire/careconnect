-- A red flag on a pre-visit form (0067) raises an alert at the clinic, in the
-- same list as vitals and missed medicines (0052, 0062). One per form: the
-- patient sending it again can add to it, but only a clinician closes it.

alter table vital_alerts
  add column pre_visit_appointment_id uuid unique
    references pre_visit_forms (appointment_id) on delete cascade,
  drop constraint vital_alerts_one_source,
  -- About a visit's vitals, a medicine not being taken, or a pre-visit form.
  add constraint vital_alerts_one_source check (
    num_nonnulls(appointment_id, medication_id, pre_visit_appointment_id) = 1
    and (medication_id is null) = (missed_since is null)
  );
