/**
 * Routes called every 5 minutes by Supabase pg_cron on staging, because
 * Vercel Hobby only runs daily crons (vercel.json). Keep in step with the
 * cron.schedule() calls in docs/staging-cron.md.
 */
export const EXTERNAL_CRONS = [
  { path: '/internal/cron/no-shows', schedule: '*/5 * * * *' },
  { path: '/internal/cron/reminders-2h', schedule: '*/5 * * * *' },
  { path: '/internal/cron/notifications', schedule: '*/5 * * * *' },
] as const;
