# Demo accounts on staging

`pnpm seed:staging` loads the same demo clinic as `pnpm dev:local` (see
[local-testing.md](local-testing.md)) into the hosted staging database, so
testers can sign in on the staging site. It only runs by hand and only
against the staging project.

## Run it

From the repo root, with the staging `DATABASE_URL` in `apps/api/.env`.

PowerShell:

```powershell
$env:DEMO_PASSWORD = '<a password only your testers know>'
pnpm seed:staging --project fpcntjrtndvbnvxkaogd --dry-run   # checks, changes nothing
pnpm seed:staging --project fpcntjrtndvbnvxkaogd
Remove-Item Env:DEMO_PASSWORD
```

Bash:

```bash
DEMO_PASSWORD='<password>' pnpm seed:staging --project fpcntjrtndvbnvxkaogd
```

| Variable | |
| --- | --- |
| `DEMO_PASSWORD` | Required, 10+ characters. Password for every demo account. Never commit it. The repo's `careconnect123` is refused because it's public. |
| `DEMO_ADMIN_PASSWORD` | Optional, 12+ characters, different from `DEMO_PASSWORD`. Creates the platform admin `admin@example.com`. Without it there's no admin account. |
| `DEMO_PATIENT_PHONE` | Optional, `+92XXXXXXXXXX`. The demo patient's mobile. Use your own test phone: staging sends real reminders. Without it he has no mobile. |
| `DATABASE_URL` | Optional; defaults to the one in `apps/api/.env`. |

Run it again any time: it moves the demo queue to today and resets the demo
accounts' passwords to the current `DEMO_PASSWORD`. Everything happens in one
transaction, so a failure changes nothing.

## Accounts

Same as locally (owner `ayesha.khan@example.com`, receptionist
`nadia.hussain@example.com`, doctor `hina.shah@example.com`, junior doctor
`usman.tariq@example.com`, nurse `sadia.bibi@example.com`, billing
`imran.ali@example.com`, patient `bilal.ahmed@example.com`), with
`DEMO_PASSWORD`, plus `admin@example.com` if you set `DEMO_ADMIN_PASSWORD`.

## Safety checks

The script stops without changing anything if:

- it's running in CI (`CI` is set)
- `--project fpcntjrtndvbnvxkaogd` is missing or different
- `DATABASE_URL` points at localhost or any project other than staging
- staging already has a demo slug or email under a different id (for
  example a real `dermatology` specialty or `khan-skin-clinic` added by hand)

## Things to know

- The repo is public, so anyone can read these demo emails. The password is
  what protects them: keep it out of chats and screenshots, and change it by
  running the script again with a new one.
- Staging's crons treat the demo queue like real bookings: upcoming ones get
  2-hour reminders (email to `@example.com` addresses goes nowhere; SMS or
  WhatsApp goes to `DEMO_PATIENT_PHONE` if set), and ones left unchecked-in
  become no-shows. Run the script again to get a fresh queue.
