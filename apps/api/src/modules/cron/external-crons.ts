/**
 * Routes called by Supabase pg_cron on staging: Vercel Hobby runs two crons,
 * each once a day (vercel.json), and those are taken. Keep in step with the
 * cron.schedule() calls in docs/staging-cron.md.
 */
export const EXTERNAL_CRONS = [
  { path: '/internal/cron/no-shows', schedule: '*/5 * * * *' },
  { path: '/internal/cron/reminders-2h', schedule: '*/5 * * * *' },
  { path: '/internal/cron/notifications', schedule: '*/5 * * * *' },
  // 8 AM in Pakistan: yesterday is over, and the doctors are about to start.
  { path: '/internal/cron/missed-doses', schedule: '0 3 * * *' },
  // 9 AM in Pakistan, with the day ahead to get to a pharmacy.
  { path: '/internal/cron/refill-reminders', schedule: '0 4 * * *' },
] as const;
