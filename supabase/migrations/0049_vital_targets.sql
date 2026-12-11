-- Blood glucose and oxygen saturation join the pre-consult vitals, and a
-- practice can set a patient's own target ranges (the Vitals tab).

alter table vitals
  add column glucose_mg_dl smallint,
  add column spo2_percent smallint;

-- { "systolic": { "low": 90, "high": 129 }, "glucose": { "low": null, "high": 160 }, ... }
-- Each range is inclusive; a measure that isn't here uses the adult
-- defaults (apps/web/lib/readings.ts). Per practice, like acuity.
alter table practice_patients
  add column vital_targets jsonb;
