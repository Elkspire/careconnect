#!/usr/bin/env node
// Loads the demo data (supabase/seed/seed.sql + demo.sql) into the hosted
// STAGING database, so the demo accounts can sign in on the staging site.
// Run by hand only; safe to run again (each run moves the demo queue to today
// and resets the demo accounts' passwords).
//
//   DEMO_PASSWORD=...  pnpm seed:staging --project fpcntjrtndvbnvxkaogd
//   add --dry-run to load everything and roll it back (checks it would work)
//
// Environment:
//   DEMO_PASSWORD        required. Password for every demo account. Never
//                        stored in the repo; pick something only your testers know.
//   DEMO_ADMIN_PASSWORD  optional. If set, also creates the platform admin
//                        (admin@example.com) with this separate password.
//                        Without it, no admin account is created or touched.
//   DEMO_PATIENT_PHONE   optional. Mobile for the demo patient Bilal Ahmed, in
//                        +92XXXXXXXXXX form. Use your own test number: staging
//                        sends real reminders. Without it he has no mobile.
//   DATABASE_URL         optional. Defaults to DATABASE_URL in apps/api/.env.
//
// See docs/staging-demo.md.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The only project this script will write to. Production must never match.
const STAGING_PROJECT_REF = "fpcntjrtndvbnvxkaogd";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(resolve(root, "apps/api/package.json"));
const postgres = require("postgres");

const step = (msg) => console.log(`\n\x1b[36m▸ ${msg}\x1b[0m`);
const fail = (msg) => {
  console.error(`\n\x1b[31m✗ ${msg}\x1b[0m`);
  process.exit(1);
};

// ---- 1. Guards: run by hand, against staging, with a real password
if (process.env.CI) fail("Refusing to run in CI. Load staging demo data by hand only.");

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const DRY_RUN = Symbol("dry run");
const projectArg = argv[argv.indexOf("--project") + 1];
if (!argv.includes("--project") || projectArg !== STAGING_PROJECT_REF) {
  fail(`Confirm the target by passing the staging project ref: --project ${STAGING_PROJECT_REF}`);
}

const fromEnvFile = () => {
  try {
    return /^DATABASE_URL\s*=\s*"?([^"\r\n]+)"?/m.exec(readFileSync(resolve(root, "apps/api/.env"), "utf8"))?.[1];
  } catch {
    return undefined;
  }
};
const databaseUrl = process.env.DATABASE_URL || fromEnvFile();
if (!databaseUrl) fail("No DATABASE_URL: set it, or put the staging one in apps/api/.env.");

let target;
try {
  target = new URL(databaseUrl);
} catch {
  fail("DATABASE_URL isn't a valid URL.");
}
const host = target.hostname;
const user = decodeURIComponent(target.username);
if (["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
  fail("DATABASE_URL points at a local database. For local demo data use `pnpm dev:local --seed`.");
}
// Pooler: user "postgres.<ref>"; direct: host "db.<ref>.supabase.co".
const ref = /^postgres\.([a-z0-9]+)$/.exec(user)?.[1] ?? /^db\.([a-z0-9]+)\.supabase\.co$/.exec(host)?.[1];
if (ref !== STAGING_PROJECT_REF) {
  fail(`DATABASE_URL is for project "${ref ?? host}", not staging (${STAGING_PROJECT_REF}). Nothing was changed.`);
}

const password = process.env.DEMO_PASSWORD ?? "";
const adminPassword = process.env.DEMO_ADMIN_PASSWORD ?? "";
const patientPhone = process.env.DEMO_PATIENT_PHONE ?? "";
if (password.length < 10) fail("Set DEMO_PASSWORD to a password of at least 10 characters.");
if (password === "careconnect123") fail("DEMO_PASSWORD can't be the local password, which is public in the repo.");
if (adminPassword) {
  if (adminPassword.length < 12) fail("DEMO_ADMIN_PASSWORD must be at least 12 characters.");
  if (adminPassword === password) fail("DEMO_ADMIN_PASSWORD must differ from DEMO_PASSWORD.");
}
if (patientPhone && !/^\+92\d{10}$/.test(patientPhone)) fail("DEMO_PATIENT_PHONE must look like +923001234567.");

// ---- 2. The demo SQL, adjusted for a shared database
// Count-checked replacements, so a change to the seed files fails loudly
// here instead of silently leaving the public password in place.
// Patterns are written without the g flag; it's added here.
const replaceExactly = (text, pattern, replacement, expected, what) => {
  const global = new RegExp(pattern.source, `${pattern.flags}g`);
  const count = text.match(global)?.length ?? 0;
  if (count !== expected) fail(`Expected ${expected} ${what} in the seed files, found ${count}. Update scripts/seed-staging.mjs.`);
  return text.replace(global, () => replacement);
};

let seedSql = readFileSync(resolve(root, "supabase/seed/seed.sql"), "utf8");
let demoSql = readFileSync(resolve(root, "supabase/seed/demo.sql"), "utf8");

// The password comes from a transaction-local setting, so it never appears
// in SQL text, logs or this file.
const PASSWORD_EXPR = "current_setting('careconnect.demo_password')";
seedSql = replaceExactly(seedSql, /'careconnect123'/, PASSWORD_EXPR, 1, "password literal in seed.sql");
demoSql = replaceExactly(demoSql, /'careconnect123'/, PASSWORD_EXPR, 2, "password literals in demo.sql");

// Bilal's mobile: yours, or none, rather than a number that may be a stranger's.
const PHONE_EXPR = "nullif(current_setting('careconnect.demo_phone'), '')";
seedSql = replaceExactly(seedSql, /'\+923007654321'/, PHONE_EXPR, 1, "patient mobile in seed.sql");
demoSql = replaceExactly(demoSql, /'\+923007654321'/, PHONE_EXPR, 1, "patient mobile in demo.sql");

// The platform admin is left out here and added separately below, only with
// its own password.
demoSql = replaceExactly(demoSql, /^.*'admin@example\.com'\),?\r?\n/m, "", 1, "admin account rows");
demoSql = replaceExactly(
  demoSql,
  /insert into public\.platform_admins[\s\S]*?on conflict do nothing;\r?\n/,
  "",
  1,
  "platform_admins inserts",
);

const ADMIN_ID = "44444444-4444-4444-4444-444444444444";
const adminSql = `
do $$
begin
  if exists (select 1 from auth.users where id = '${ADMIN_ID}') then
    update auth.users set
      email = 'admin@example.com',
      encrypted_password = extensions.crypt(current_setting('careconnect.admin_password'), extensions.gen_salt('bf')),
      email_confirmed_at = coalesce(email_confirmed_at, now())
    where id = '${ADMIN_ID}';
  else
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      created_at, updated_at, raw_app_meta_data, raw_user_meta_data,
      is_sso_user, is_anonymous,
      confirmation_token, recovery_token, email_change_token_new, email_change
    ) values (
      '00000000-0000-0000-0000-000000000000', '${ADMIN_ID}',
      'authenticated', 'authenticated', 'admin@example.com',
      extensions.crypt(current_setting('careconnect.admin_password'), extensions.gen_salt('bf')), now(),
      now(), now(), '{"provider":"email","providers":["email"]}', '{}',
      false, false,
      '', '', '', ''
    );
  end if;
  insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values ('${ADMIN_ID}', '${ADMIN_ID}',
          jsonb_build_object('sub', '${ADMIN_ID}', 'email', 'admin@example.com', 'email_verified', true),
          'email', now(), now(), now())
  on conflict (provider_id, provider) do update set identity_data = excluded.identity_data;
  insert into public.platform_admins (id) values ('${ADMIN_ID}') on conflict do nothing;
end $$;
`;

// ---- 3. Load, all or nothing
const sql = postgres(databaseUrl, { prepare: false, max: 1, connect_timeout: 15, onnotice: () => {} });

try {
  step(`Checking staging (${host}) for rows that would clash with the demo data`);
  // The demo rows use fixed ids. A real row with the same slug, email or
  // number under a different id means someone made it by hand: stop rather
  // than guess.
  const clashes = await sql`
    select 'specialty ' || slug as what from public.specialties
      where slug = 'dermatology' and id <> 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    union all
    select 'practitioner ' || slug from public.practitioners
      where (slug = 'dr-ayesha-khan' and id <> '11111111-1111-1111-1111-111111111111')
         or (slug = 'dr-usman-tariq' and id <> '55555555-5555-5555-5555-555555555555')
         or (slug = 'dr-hina-shah' and id <> '77777777-7777-7777-7777-777777777777')
    union all
    select 'organisation ' || slug from public.organisations
      where slug = 'khan-skin-clinic' and id <> 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
    union all
    select 'branch ' || slug from public.branches
      where (slug = 'khan-skin-clinic-gulberg' and id <> 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb')
         or (slug = 'khan-skin-clinic-dha' and id <> 'cccccccc-0000-0000-0000-0000000000d5')
    union all
    select 'account ' || email from auth.users
      where email in ('ayesha.khan@example.com', 'bilal.ahmed@example.com', 'nadia.hussain@example.com',
                      'admin@example.com', 'usman.tariq@example.com', 'hina.shah@example.com',
                      'sadia.bibi@example.com', 'imran.ali@example.com')
        and id not in ('11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222',
                       '33333333-3333-3333-3333-333333333333', '44444444-4444-4444-4444-444444444444',
                       '55555555-5555-5555-5555-555555555555', '77777777-7777-7777-7777-777777777777',
                       '88888888-8888-8888-8888-888888888888', '99999999-9999-9999-9999-999999999999')
  `;
  if (clashes.length) {
    fail(`Staging already has these under other ids, so nothing was loaded:\n  ${clashes.map((c) => c.what).join("\n  ")}`);
  }

  step(`${dryRun ? "Dry run: loading, then rolling back" : "Loading demo data into staging"} (one transaction: all of it or none)`);
  await sql.begin(async (tx) => {
    await tx`select set_config('careconnect.demo_password', ${password}, true),
                    set_config('careconnect.admin_password', ${adminPassword}, true),
                    set_config('careconnect.demo_phone', ${patientPhone}, true)`;
    await tx.unsafe(seedSql);
    await tx.unsafe(demoSql);
    if (adminPassword) await tx.unsafe(adminSql);
    if (dryRun) {
      const [counts] = await tx`
        select (select count(*) from auth.users where email like '%@example.com')::int as accounts,
               (select count(*) from public.appointments where id::text like 'eeeeeeee-0000-0000-0000-%')::int as appointments`;
      console.log(`  Would load ${counts.accounts} accounts and ${counts.appointments} demo appointments.`);
      throw DRY_RUN;
    }
  });
} catch (error) {
  await sql.end({ timeout: 5 });
  if (error === DRY_RUN) {
    console.log("\n\x1b[32m✓ Dry run passed. Nothing was changed on staging.\x1b[0m");
    process.exit(0);
  }
  fail(`Loading failed and nothing was changed: ${error.message}\nIf staging is behind on migrations, wait for the staging deploy to finish and run this again.`);
}
await sql.end({ timeout: 5 });

console.log(`
\x1b[32m✓ Demo data loaded into staging\x1b[0m

  Sign in with any of these, using DEMO_PASSWORD:
    ayesha.khan@example.com     Dr. Ayesha Khan: owner of two branches (Gulberg, DHA)
    nadia.hussain@example.com   Nadia Hussain: receptionist, front desk at /desk/khan-skin-clinic-gulberg
    hina.shah@example.com       Dr. Hina Shah: doctor at Gulberg
    usman.tariq@example.com     Dr. Usman Tariq: junior doctor (assigned patients)
    sadia.bibi@example.com      Sadia Bibi: nurse
    imran.ali@example.com       Imran Ali: billing
    bilal.ahmed@example.com     Patient: Bilal Ahmed${patientPhone ? ` (mobile ${patientPhone})` : " (no mobile set)"}
${adminPassword ? "    admin@example.com           Platform admin, using DEMO_ADMIN_PASSWORD\n" : "  The platform admin wasn't created (set DEMO_ADMIN_PASSWORD to add it).\n"}
  Today's demo queue was re-created around the current time.
`);
