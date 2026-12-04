alter table branches
  add column quiet_start time,
  add column quiet_end   time,
  add constraint branches_quiet_hours_pair check (
    (quiet_start is null and quiet_end is null)
    or (quiet_start is not null and quiet_end is not null and quiet_start <> quiet_end)
  );

alter table notification_log
  add column send_after   timestamptz,
  add column template_key text,
  add column payload      jsonb,
  add column locale       text,
  add column recipient    jsonb;          -- { userId, phone?, email? }

create index notification_log_due_idx
  on notification_log (send_after) where status = 'queued';