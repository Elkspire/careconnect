# Staging cron jobs (Supabase pg_cron)

Vercel Hobby only runs crons once a day, so `apps/api/vercel.json` keeps just
the two daily jobs (24h reminders at 13:00 UTC, no-show sweep at 16:00 UTC).
Everything else is called by `pg_cron` in the **staging** Supabase project
instead. The routes it calls are listed in
`apps/api/src/modules/cron/external-crons.ts`; keep the two in step.

| Job | Route | What it does |
| --- | --- | --- |
| `no-shows-5m` | `/internal/cron/no-shows` | A visit left `booked` past its end becomes a no-show within 5 minutes, day or night. |
| `reminders-2h-5m` | `/internal/cron/reminders-2h` | The 2h reminder lands 2h–1h55m before the visit. It ignores quiet hours. The pre-visit form reminder goes in the same run and waits for quiet hours (dropped if they'd hold it past the visit). From 18:30 to midnight Pakistan time it also sends tomorrow's day-before reminders (and pre-visit form reminders) to visits booked after the 6 PM run; those already reminded are skipped. |
| `notifications-5m` | `/internal/cron/notifications` | Sends notifications held for a clinic's quiet hours once they end. |
| `missed-doses-daily` | `/internal/cron/missed-doses` | Once a day at 8 AM in Pakistan: raises an alert for medicines not checked off for as many days as the practice's rule says. Practices without that rule are skipped. |
| `refill-reminders-daily` | `/internal/cron/refill-reminders` | Once a day at 9 AM in Pakistan: tells patients whose counted medicine will run out within 5 days, and again the day before it runs out. One message per count each time. |

Every route answers 401 without `Authorization: Bearer $CRON_SECRET`.

## One-time setup

Run in the staging project's SQL editor. Never put the secret in this file.

1. **Database → Extensions**: enable `pg_cron` and `pg_net`.
2. Store the secret. It must equal `CRON_SECRET` in the Vercel API project's
   **Production** environment, which is staging.

   ```sql
   select vault.create_secret('<CRON_SECRET from Vercel Production>', 'cron_secret');
   ```

3. Schedule the jobs. Schedule each one only after the API deploy that adds
   its route is live, or it gets 404 every 5 minutes.

   ```sql
   select cron.schedule('no-shows-5m', '*/5 * * * *', $$
     select net.http_get(
       url := 'https://careconnect-api-delta.vercel.app/internal/cron/no-shows',
       headers := jsonb_build_object('Authorization', 'Bearer ' ||
         (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
       timeout_milliseconds := 30000);
   $$);

   select cron.schedule('reminders-2h-5m', '*/5 * * * *', $$
     select net.http_get(
       url := 'https://careconnect-api-delta.vercel.app/internal/cron/reminders-2h',
       headers := jsonb_build_object('Authorization', 'Bearer ' ||
         (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
       timeout_milliseconds := 30000);
   $$);

   -- Added with quiet hours (migration 0034).
   select cron.schedule('notifications-5m', '*/5 * * * *', $$
     select net.http_get(
       url := 'https://careconnect-api-delta.vercel.app/internal/cron/notifications',
       headers := jsonb_build_object('Authorization', 'Bearer ' ||
         (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
       timeout_milliseconds := 30000);
   $$);

   -- Added with alert rules (migration 0062). 03:00 UTC is 8 AM in Pakistan.
   select cron.schedule('missed-doses-daily', '0 3 * * *', $$
     select net.http_get(
       url := 'https://careconnect-api-delta.vercel.app/internal/cron/missed-doses',
       headers := jsonb_build_object('Authorization', 'Bearer ' ||
         (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
       timeout_milliseconds := 60000);
   $$);

   -- Added with refill reminders (migration 0069). 04:00 UTC is 9 AM in Pakistan.
   select cron.schedule('refill-reminders-daily', '0 4 * * *', $$
     select net.http_get(
       url := 'https://careconnect-api-delta.vercel.app/internal/cron/refill-reminders',
       headers := jsonb_build_object('Authorization', 'Bearer ' ||
         (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
       timeout_milliseconds := 60000);
   $$);
   ```

   The 30-second timeout covers a cold Vercel function; pg_net's default of
   5 seconds is too short.

## Checking it

```sql
-- Did the jobs run?
select jobname, status, start_time from cron.job_run_details d
  join cron.job j using (jobid) order by start_time desc limit 10;

-- What did the API answer? Expect 200: {"noShows":…}, {"reminders":…}, {"sent":…}, {"alerts":…}, {"reminded":…}
select status_code, left(content, 120), created from net._http_response
  order by created desc limit 10;
```

A `401` means the Vault secret doesn't match Vercel's Production
`CRON_SECRET`. Check the value with:

```sql
select length(decrypted_secret) as len, left(decrypted_secret, 2) as starts,
       right(decrypted_secret, 2) as ends, decrypted_secret ~ '[\s"'']' as has_space_or_quote
from vault.decrypted_secrets where name = 'cron_secret';
```

## Changing the secret

1. Set the new value in Vercel (API project → Settings → Environment
   Variables → `CRON_SECRET`, Production), then **redeploy**: Vercel only
   applies variable changes to new deployments.
2. Update Vault to match. The next run picks it up.

   ```sql
   select vault.update_secret(
     (select id from vault.secrets where name = 'cron_secret'),
     '<new CRON_SECRET>'
   );
   ```

## Stopping a job

```sql
select cron.unschedule('notifications-5m');
```
