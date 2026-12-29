-- Scheduled sends can also go by SMS (0079 was email only), and every
-- failed delivery keeps its reason so the clinic can see why.
alter table scheduled_emails add column also_sms boolean not null default false;
alter table notification_log add column error text;
create index notification_log_failed_idx on notification_log (created_at desc) where status = 'failed';