# Testing locally

Run the whole app on your machine against a local database, with demo
accounts and a queue for today. Nothing touches staging, and no SMS,
WhatsApp, email or push message is sent.

## One-time setup

- Node 20+ and pnpm, then `pnpm install` from the repo root
- [Docker Desktop](https://www.docker.com/products/docker-desktop/)
- The [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started)

Your `apps/api/.env` and `apps/web/.env.local` can stay pointed at staging.
`pnpm dev:local` overrides them for that run only.

## Start

Start Docker Desktop, wait until it says it's running, then from the repo root:

```bash
pnpm dev:local
```

This starts local Supabase if it isn't running (the first time downloads
images and takes a few minutes), loads the demo data, then runs the web app on
http://localhost:3000 and the API on http://127.0.0.1:3001. Ctrl+C stops the
apps. Supabase keeps running in Docker until you run `supabase stop`.

| Command | What it does |
| --- | --- |
| `pnpm dev:local` | Start everything; moves the demo queue to today |
| `pnpm dev:local --reset` | Wipe the local database back to the seed first |
| `pnpm dev:local --seed` | Only refresh the demo data (apps already running) |
| `supabase stop` | Stop the local database (data is kept) |

Studio, at http://127.0.0.1:54323, lets you look at and edit the local tables.

## Accounts

Sign in with the email; the password is always **careconnect123**.

| Email | Who | Where to start |
| --- | --- | --- |
| ayesha.khan@example.com | Dr. Ayesha Khan, owner of two branches (Gulberg and DHA) | /clinic/khan-skin-clinic-gulberg/dashboard |
| nadia.hussain@example.com | Nadia Hussain, receptionist at Gulberg | /desk/khan-skin-clinic-gulberg |
| hina.shah@example.com | Dr. Hina Shah, doctor at Gulberg (all patients, prescribes) | /clinic/khan-skin-clinic-gulberg/dashboard |
| usman.tariq@example.com | Dr. Usman Tariq, junior doctor at Gulberg, assigned two patients | /clinic/khan-skin-clinic-gulberg/dashboard |
| sadia.bibi@example.com | Sadia Bibi, nurse at Gulberg (records and vitals, no prescriptions) | /clinic/khan-skin-clinic-gulberg/dashboard |
| imran.ali@example.com | Imran Ali, billing at Gulberg (the desk's Billing screen only) | /desk/khan-skin-clinic-gulberg/billing |
| admin@example.com | Platform admin | /admin/practitioners |
| bilal.ahmed@example.com | Patient, Bilal Ahmed | / |

These accounts exist only in your local database. To use them on the
staging site, see [staging-demo.md](staging-demo.md).

Each start re-creates today's demo queue around the current time: a completed
visit, two checked in, a no-show and later bookings at Gulberg, plus two at DHA,
one of Dr. Hina's visits at noon and two tomorrow, and two booking requests for her.
Anything you did to those demo appointments (vitals, notes) is cleared then.
Everything else you create stays until `--reset`.

**Emails.** Sign-up confirmations, staff and patient invites and password
resets are real emails, caught locally by Mailpit at http://127.0.0.1:54324.
Open the email there and click its link (it goes to http://localhost:3000).
Any made-up address works, e.g. `new.nurse@example.com`.

## What to check

**Signing in** (http://localhost:3000/login)
- Email and password; the role cards still say which kind of account it is
- "Create account": a patient or practitioner signs up, gets a confirmation email in Mailpit, and lands in the app after clicking it
- "Forgot password?": a reset email in Mailpit, then choose a new password
- Staff → Invite (as the owner) a new email: the invite email in Mailpit leads to "Choose your password", then their workspace
- Phone numbers no longer sign anyone in; a patient's mobile is a contact number on their profile

**Clinic workspace** (owner)
- Navy sidebar on the left; today's date under the clinic name at the top
- Branch switcher at the bottom of the sidebar: switching from Patients lands on DHA's Patients, and the queue changes
- Today: KPI cards, the queue board, check in, record vitals, attach a report
- Queue board: Arriving (Check in) → Waiting → Vitals → Ready for doctor → With doctor → Billing → Done. Each card's button moves the patient on, "Back to …" undoes a wrong click, and the badge shows minutes at that stage (red from 30). Saving vitals moves a waiting patient to Ready; "Finish visit" completes it
- Drag and drop on the board: drag a card (by its grip on a phone or tablet) to any stage, or onto Done to finish the visit. Dropping an Arriving card on the board opens the check-in wizard on that booking
- Live: open Today in two browsers (say the receptionist and the nurse). A move in one shows in the other within a second or two, with no reload
- Urgent first: a patient checked in with a quick-triage flag goes to the top of their column, ahead of lower tokens, and their token slip counts as ahead only the urgent patients checked in before them
- Doctors strip (above the board): each doctor's status. Dr. Ayesha starts In consult (her patient is with her); Dr. Hina starts Running late, 20 min. Change sets Available, In consult, Prayer break (back in N min) or Running late (how late). Calling a patient in sets In consult by itself; the last patient leaving sets Available again, unless the desk set a break. Another desk sees every change without reloading
- Running late can email the doctor's patients still to see today (booked or waiting): tick the box in Change, or press Email patients. Only patients with an app account can be emailed (Bilal Ahmed is the demo one); the strip says how many can't. The same delay isn't emailed twice; a longer one is. Locally the email isn't sent: see notification_log (event appointment.delayed). A new patient's token slip adds the delay to their estimated wait
- Waiting-room TV (top of Today): pick Urdu, English or both, then Open the link (or copy it to the TV's browser). It needs no sign-in: try it in a private window. It shows each doctor's status, the token with them, the next four and how many are waiting, never a patient's name. Move a card to With doctor and the TV shows the new token within a second or two, highlighted. Stop the API and the last numbers stay up with "Reconnecting". Make a new link stops the old one within 15 seconds. Needs migration 0046
- Check in (top of Today, or a card's Check in) opens the four-step wizard: find today's booking (search by name, phone or MRN) → confirm the reason, tick any quick-triage flags (the card then says Urgent), optional vitals (nurse or doctor only; saving them sends the patient straight to Ready), consent → who pays and when → the token slip ("A-003": the doctor's letter and the day's number), with patients ahead, a rough wait and Print slip. Cards on the board show the token
- The junior doctor sees fewer menu items than the owner, and only their assigned patients

**Schedule** (Schedule in the sidebar, as the receptionist or owner)
- One column per doctor at Gulberg (Dr. Ayesha Khan and Dr. Hina Shah), times in PKT, the hours they don't work hatched, a red line at the current time
- Today / ‹ › move between days; the doctor chips hide or show a column; Day / List switches to a table of the day
- Click a visit: the panel shows age, sex, reason, and Check in (today), Reschedule and Cancel appointment
- Reschedule: five days of the doctor's open slots; "Confirm new time" moves it and texts the patient
- "+ New appointment": search the patient by name, MRN or phone (only this branch's patients), pick the doctor, day and slot. Confirmed straight away
- Pending requests: Dr. Hina has "Approve app bookings first" on (Working hours, as her owner), so patients' own bookings with her wait here. Two are in the demo. Accept confirms and messages the patient; Decline frees the slot and sends your message
- As the patient (bilal.ahmed@example.com), book with Dr. Hina: "Request sent", and the visit says "Waiting for the clinic to confirm" until the front desk answers. "Withdraw request" works any time
- The junior doctor sees patients they aren't assigned as "Busy" and has no Pending requests card
- Requests nobody answers before their time are cancelled by the evening no-show job, and the patient is told

**Patients** (Patients in the sidebar)
- Every patient and family member has an MRN (CC-#####); columns for CNIC / B-Form, acuity, status and primary doctor
- Tabs: All, Current, New, Discharged, High priority; acuity chips; search by name, MRN, CNIC or phone
- As the receptionist, CNICs are masked (61101-•••••••-3) but searching the full number still finds the patient
- Open a patient: "Edit care details" sets acuity, primary doctor and discharge (doctors and nurses); the front desk can add the CNIC / B-Form
- The record's header shows allergies, conditions, payer, doctor, last and next visit; the star is the same one as on the list
- Overview (try Zubaida Khan): the latest blood pressure, heart rate, glucose, SpO2, temperature and weight, marked High, Low or Normal against the patient's own targets, or the usual adult ranges (none for children), then recent activity, medicines, medical history and family
- Timeline: visits, notes, prescriptions, records and readings, newest first, with a filter for each. "Attach a report" on Today adds a record
- Vitals: a trend chart per measure with its target band (hover, or focus a chart and use the arrow keys), then the measurement history. Zubaida has her own blood pressure target (under 130/80); "Edit targets" sets any measure's low and high, and empty ones go back to the usual range. Glucose and SpO2 are taken with the other vitals at check-in and on the queue board
- A visit's note (Write note on Today or the Timeline): pick history chips (symptoms, onset, timing), write findings and a diagnosis. It saves itself about a second after you stop and says when. Templates adds a saved note to this one, never over it, and can save this note as a new one; the demo has two. Sign & save note makes it read-only, with who signed and when. Until then it's a Draft on the Timeline, and the patient sees only a prescription, not the note. With the same note open in two windows, the second to save is told it has changed and stops saving. Needs migration 0059
- Pre-visit form, at the top of a visit: what the patient sent, red flags first. It shows only once they've sent it, and each look is on the audit trail
- Diagnosis codes, on a visit's note: press the ICD-10 box for everyday diagnoses, or search by name, code or everyday word (asthma, J45, BP, heart attack). British spellings work. Pick as many as apply, up to 12. The list is ICD-10-CM 2026 at up to four characters
- Pain map, on a visit's note: press a place on the front or back view, then a score from 0 to 10; add what it feels like and a remark. It saves and locks with the note. The record's Pain map tab shows each place's latest score and the ones before: Zubaida Khan's right knee went from 8 to 6
- Repeated medicines, on a prescription: type Norvasc for Zubaida Khan and it says Amlodipine is already on her list (same ingredient). Brufen on one line and Voltral on the next says both are NSAIDs. Saving needs a tick that it's been seen; the API refuses without it. It looks at this prescription, the practice's medications list, prescriptions from other visits that haven't run out (30 days if they don't say how long), and the patient's medical summary. Add medication on the record checks the medications list
- Allergies, on a prescription: type Augmentin for Zubaida Khan (allergic to penicillin) and it says it's in the same family; Velosef, a cephalosporin, gets a softer note. Saving warns again but isn't refused. It knows common names and brands only
- Urdu directions, on a prescription: 1 tablet, 1+0+1, 5 days, after meals fills in the Urdu below the line. It can be changed by hand; changing the line writes it again. A dose or frequency it can't read (1-2 tablets, 1x3) gives no Urdu and says why. The patient sees it under the medicine in their vault. All four need migration 0061
- Medications (try Zubaida Khan): what she's on, with adherence from her check-ins over the last 30 days (green 85% and up, orange from 70%, red below), and past medications with who stopped them and why. "Add medication" (every day, on specific days, or as needed; up to four doses a day) and "Stop" are for clinical staff. One added by a nurse or junior doctor says "Waiting for a doctor" and the patient doesn't see it; the owner or a doctor finds it on Today and presses Confirm or Remove on this tab. Needs migration 0063. Adherence counts only from the day the patient first checked a dose off, so someone who never uses the app shows "No check-ins yet", not 0%
- Labs tab (try Bilal Ahmed; needs migration 0069): type in a lab's printed report, picking a panel or adding tests one by one. Copy the lab's own range; High and Low come only from that. A result in words (e.g. Positive) needs a tick if it's not normal. The patient sees it as soon as it's saved and is notified of a new report, not of an edit
- As the receptionist: the header without allergies or conditions, and only visits on the timeline
- Status works itself out: New until the first visit, then Current; Discharged until they visit again
- As the patient (bilal.ahmed@example.com): Home shows your MRN, mobile and CNIC; Family lets you add a child's B-Form
- Home also lists today's medicines for Bilal and his son Ayaan: "Take" checks a dose off (press again to undo). That's what the clinic's Medications tab counts as adherence

**Patients list** (Patients in the sidebar)
- Data check banner: possible duplicates, patients missing a CNIC, vitals older than 90 days (Zubaida Khan). "Review issues" lists each; the X hides it until the numbers change
- Filters: search, provider, payer, city, age range, acuity, favorites (star a patient first); tab counts follow the filters
- Click a name: the side panel shows phone, CNIC, next appointment, payer, city, family, and the latest vitals for staff who can see records
- "Add patient" (front desk and clinical staff): a new household gets an account on their email; "Link to family account" adds them as a family member instead. A CNIC or email already on CareConnect is caught before anything is created. If it belongs to a patient of another branch of the practice, that record is added to this branch's list too (the other branch keeps it). Needs migration 0048
- "Export" (owner only) downloads the filtered list as CSV; it appears under Exports in the Audit trail

**Duplicates** (Patients, as the receptionist or a doctor)
- The data check above the list counts possible duplicates and patients missing a CNIC; "Review duplicates" lists them side by side
- Two are in the demo: "M. Imran Qureshi" (same CNIC as Muhammad Imran Qureshi) and Bilal Ahmed added as his own family member (same mobile and date of birth)
- "Review & merge": choose which record to keep. The other disappears from the list, its MRN still finds the kept one, and its visits show in the kept record's history ("from CC-…")
- "Undo merge" on either record separates them again; "Not the same person" stops flagging a pair
- Each merge, undo and dismissal is in the owner's Audit trail under Edits

**Roles and permissions** (Staff page, as the owner)
- The Role permissions table matches the plan: 11 permissions across owner, doctor, junior doctor, nurse, receptionist and billing
- The receptionist can't open clinical records until you invite them with "View patient records" switched on
- The nurse can read and write notes and vitals, but the prescription form is read-only, and only a doctor can sign a note
- Billing staff see only Billing, Tasks and Notifications

**Co-sign** (junior doctor, then owner)
- As the junior doctor, open Ayesha Siddiqui's visit from Today, save a note, then a prescription: it says it's waiting for the owner's co-sign
- As the owner, Today links to **Co-sign** in the sidebar. Imran Qureshi's amoxicillin (written by the junior doctor) is marked: he's allergic to it. A penicillin allergy marks it too
- **Send back** needs a reason. The junior doctor is notified, sees the reason on their own Co-sign page and on the visit, and changes the prescription; it then waits for the owner again
- If the junior doctor changes a prescription while the owner has it open, co-signing is refused until the owner reads the new one
- The owner gets an in-app notification when it's written

**Visit summary** (a doctor, on a visit whose note is signed)
- Under the prescription, add advice and a follow-up date and pick the app, email, SMS or WhatsApp (app and email are ticked). It waits while the prescription needs a co-sign
- Without Twilio and WhatsApp credentials, SMS and WhatsApp say "not set up for this clinic yet"; the app still gets it
- As the patient, Notifications and the health vault link to the summary
- The link in the email or SMS (`/v/…`) needs no sign-in, asks for the year of birth and locks after 5 wrong years. Locally, read the link from `notification_log`

**Dashboard** (owner, doctor, junior doctor or nurse: the first page after signing in)
- Key numbers, high-acuity alerts, booking requests, today's queue, my tasks and the risk mix. Accept, decline and acknowledge work from here
- **Customize widgets**: hide one, move another, save. It's the same on another device and at the other branch, and nobody else's changes
- The junior doctor gets no booking requests or takings, and only their assigned patients are counted. The front desk still starts on Today

**Tasks** (Tasks in the sidebar, everyone; needs migration 0065)
- **New task**: what needs doing, who does it, the due date, a priority and, if you like, a patient. Whoever gets it is notified; the message leaves out what it says and who it's about
- Mine, Given by me and, for the owner, Everyone. Overdue first, then today, upcoming, and those done in the last 30 days
- Whoever has a task ticks it off (tick again to reopen). Whoever gave it, or the owner, can edit, pass on or delete it
- "My tasks" is also a dashboard widget, and a patient's record (Overview) lists everyone's tasks about them for staff who can read records
- The junior doctor can't be given a task about a patient they aren't assigned. Unassign one later and their task disappears for them; the owner and whoever gave it are told to pass it on

**Search** (needs migration 0066)
- The search box in the top bar (clinic workspace, and the front desk for the receptionist): press `/` or Ctrl+K, type 2+ letters of a name, MRN, CNIC or phone. Arrow keys and Enter open a record; the last row opens the Patients page with that search. Matching pages (e.g. "tasks") are listed too
- The junior doctor only finds their assigned patients
- Patients → **Advanced search**: several payers or cities at once, age, sex, seen in the last / not seen for, upcoming visit, leave out discharged
- With "View patient records" (not the receptionist): condition or diagnosis (text or ICD code, e.g. E11), medicine and allergy. Each such search shows on Audit as "viewed patient search", with the filters and how many matched
- What's set shows as chips; × removes one. **Save this search** names it; it shows under Saved searches for you only, at this branch (up to 20). × deletes it. Export keeps the filters

**Alerts** (owner, doctor or nurse: Alerts in the sidebar)
- As the owner, Alert rules: switch the built-in alert off, add a rule, change it, switch it off, delete it
- Record SpO2 89 for a patient: the alert shows on Today and Alerts. Acknowledge it with a note; it moves to "Acknowledged in the last 30 days" with who and when
- As the patient, send a pre-visit form with "Chest pain": the alert shows on Today, Alerts and the dashboard with the number to call, and the visit's doctor and the owner are notified (the message leaves out who and what). Changing the form doesn't remove it; a new red flag opens it again
- "Medicine not checked off" is checked once a day by `GET /internal/cron/missed-doses` (see docs/staging-cron.md)

**Security** (owner, Security in the sidebar)
- Mask numbers: the receptionist sees patients' numbers as 92300••••321; the owner and doctors see them in full
- Auto-lock: staff without a PIN are signed out after 10 idle minutes and land on sign-in with a note saying why
- Front desk PIN lock (sign in as the receptionist):
  - **Set PIN** in the header, choose e.g. 2580. Easy PINs (1111, 1234, 9876) are refused, and both boxes must match.
  - **Lock** takes you to "Screen locked — Enter your 4-digit PIN". Reloading or opening another clinic page keeps you there.
  - A wrong PIN shows how many tries are left; after 5 wrong tries the session is signed out ("Too many wrong PINs").
  - The right PIN (numpad or keyboard) returns you to the page you were on.
  - With a PIN set, 10 idle minutes lock to the PIN screen instead of signing out.
  - Locks, unlocks, PIN changes and PIN sign-outs appear in the audit trail.
- "Record video consults, with consent" turns on the record button in video calls (see Video and audio calls below)

**Second sign-in step** (owner, Security → "Second sign-in step on new devices")
- Off by default. Switch it on and save: you go straight to setting up an authenticator app (Google or Microsoft Authenticator: scan the QR code, enter the 6-digit code)
- Sign in as the receptionist in another browser: set-up first, then the desk. A third browser asks only for a code
- Five wrong codes lock it for 15 minutes; a used code doesn't work twice
- Staff → "Reset authenticator" for someone who lost their phone: they set it up again
- Switch it off again when you're done, or every demo sign-in will ask for a code

**Audit trail** (owner, Audit trail in the sidebar)
- All / Views / Edits / Exports / Security, plus person and date filters
- Sign in as anyone through the sign-in page: Security shows it, with browser and IP
- Inviting or removing staff, security changes, verified devices and resets all appear under Security

**Visit types, breaks and blocks** (owner, Working hours in the sidebar)
- Visit types and fees: tick what you offer (In-clinic, Video, Audio call, Home visit), each with its own fee. Gulberg starts with in-clinic Rs 2,500, video Rs 1,500 and audio Rs 1,000
- Each sitting can be limited, e.g. Saturday "Video & audio only". Limiting a sitting to a type you don't offer is refused
- Breaks: name, times and days, e.g. "Lunch & prayer break" 13:00-14:00 Mon-Sat (the DHA branch has one already). Nothing can be booked across it
- Blocked time (below the form): a date, from/to and a reason ("OT — elective C-section"). Those slots disappear from booking. Booked appointments already in that time stay, and are listed under the block to move
- As the patient, book this doctor: pick a visit type (each shows its fee), and the slots change with it. A home visit asks for the address. My appointments shows the visit type and the fee quoted
- Today's queue tags video, audio and home visits; one of today's demo bookings is a video visit
- Find a doctor shows "From Rs 1,500" (the lowest fee); the doctor's page lists each visit type with its fee

**Front desk** (receptionist, or owner via "Front desk" in the sidebar)
- Appointments (in the rail): today's or tomorrow's list, with Not arrived / Arrived / No-show filters. A patient 10 minutes past their time says Late. Check in opens the wizard; Reschedule (before the time) and Cancel are here too
- No-show (once the visit's time has come): the patient is asked to "book again", with a link to that doctor's open slots. The page says if it couldn't reach them: locally nothing goes out by SMS or WhatsApp, so it's in the patient's notifications only, with a Book again link (sign in as Bilal). Patients the clinic registered without an app account can't be messaged. Visits nobody marks still become no-shows, with the same message, when the no-show job runs
- Book again on a no-show opens Phone booking with the patient and doctor picked
- Phone booking: find the caller by phone, name or MRN, then doctor, type (if the doctor offers more than in-clinic), day and slot. Not on the list: New caller takes name, mobile and email, registers them and books in one go (the invite is in Mailpit)
- Narrow icon rail: Queue, Appointments, Patients, Billing, Claims, Day close, Clinic
- Billing: move a patient to Billing on the queue board and they appear under To collect (so does anyone checked in to pay in advance). Their invoice opens with the consultation at the doctor's fee; the payer's cover comes off it (State Life, Jubilee, EFU and Adamjee pay 80% of the consultation, Sehat Card all of it and lab tests). Add services from the price list, pick a discount (it comes off after the cover), change the payer. Cash needs the amount handed over and shows the change. Card takes the approval code from the POS slip (optional) and prints it on the receipt. Paying at Billing ends the visit; paying in advance leaves them in the queue, and anything added later is collected at the end. The receipt prints on its own; Paid today reprints it
- JazzCash / Easypaisa (sandbox): pick one, type the patient's mobile (e.g. 0300 1234567) and Send request. The invoice locks and shows Waiting for the patient with a countdown (5 minutes). Open the test phone: approve with any 4 or 5 digit MPIN and the desk shows the receipt by itself, with the wallet's reference; 0000 or Decline shows why it didn't go through, and the desk can take another method. Cancel request frees the invoice
- Bill to the payer (a patient with a payer, at Billing only): the patient pays nothing; their share goes on the payer's claim, and the receipt says so
- Patient's app (at Billing, for a patient with a CareConnect sign-in, such as Bilal): the visit ends without a payment and the balance goes to their Bills page, with a message. It's listed under Sent to the app until it's paid; open it to take cash or card here instead. While the patient is paying it in the app the invoice is locked for a few minutes. Payments made in the app say "in app" under Paid today, aren't in the drawer, are on their own line at Day close and are refunded in cash
- Claims (rail): the demo has five, one at each stage, with their history. Every visit with a payer that's billed adds one for the cover. Update moves a claim on: Approved and Paid need the amount (no more than claimed), Query raised and Rejected need a note
- A visit a payer covers in full (Sehat Card) can be finished from the queue board without opening Billing; its claim is raised all the same
- All of this is posted to the ledger, which has no screen yet: see [ledger.md](ledger.md)
- Refunds: take an advance, cancel the visit, and it's listed under To refund at Billing. A finished visit's payment today has a refund button under Paid today. Refund all or part, the way it was paid or in cash; a reason is needed. Cash refunds come off Day close's expected cash, and can't be more than the drawer should hold
- Receipts are headed with the branch's name and address and the practice's NTN (the demo's is 1234567-8)
- Day close (rail): collections by method, and the cash drawer: opening float (Rs 5,000 at Gulberg) plus today's cash payments is the expected cash. Type what was counted and it shows balanced, over or short; Close day asks for an optional note. After that no payment is taken today, by any method, until the owner (Ayesha Khan, from Front desk in the clinic sidebar) presses Reopen day. It won't close while a JazzCash / Easypaisa request is waiting. A past day that took payments and wasn't closed is listed at the top, and can be closed for 30 days. `pnpm dev:local --seed` opens today again
- Imran Ali (billing) signs in with "I'm clinic staff" and lands on Billing, with Billing, Claims and Day close in the rail
- Check a patient in here, then open the clinic's Today page: it shows there too
- The junior doctor is refused at /desk/khan-skin-clinic-gulberg

**Billing settings** (owner: Billing in the sidebar)
- Receipts and cash drawer: the practice's NTN (1234567-8, or a 13-digit CNIC; empty prints none) and this branch's opening float
- Services: the price list the desk adds from (name, category, price). Names are unique, any case. Changing a price doesn't touch bills already made
- Discount presets: name and percent off
- Payer cover: each payer's share of each category, 0 to 100%; empty is none. Applies to bills opened afterwards, or when a bill's payer is changed
- The receptionist is refused here

**Admin** (admin@example.com)
- Verification and Reported reviews in the sidebar, with how many are waiting
- The patient opening /admin/practitioners gets the normal site header and an access message
- **Payments** (needs migration 0071; see docs/payment-webhooks.md): every wallet and card answer on the sandbox pages now arrives as a signed webhook. A late approval: send a JazzCash request from the desk, cancel it (or let it expire), then on the test phone press "approve it anyway". If the bill still owes it, it's paid, marked late. If the desk took cash first, it's refunded through the sandbox, the patient (with a sign-in) gets a "refunded" message, and it's listed under Refunds here. Needs a look lists webhooks that matched nothing or didn't add up: match one by reference (JC-, EP- or OP- and 16 hex digits) or dismiss it. A webhook by hand, with the local secret:
  ```sh
  body='{"id":"evt_test1","type":"payment.approved","reference":"JC-0000000000000000","amount":100}'
  t=$(date +%s); sig=$(printf '%s.%s' "$t" "$body" | openssl dgst -sha256 -hmac careconnect-sandbox-webhook-secret | sed 's/.* //')
  curl -s http://127.0.0.1:3001/payments/webhooks/sandbox -H 'content-type: application/json' -H "CareConnect-Signature: t=$t,v1=$sig" -d "$body"
  ```
  An unknown reference shows under Needs a look; sending the same id again answers `"duplicate":true`

**Patient** (bilal.ahmed@example.com)
- Same navy sidebar: Home, Find a doctor, appointments, medicines, lab reports, family, records, notifications
- **Home**: the next appointment (when, doctor, clinic, waiting for the clinic to confirm) and today's medicines to tick off. With family members, the chips at the top switch between Everyone, Me and each of them
- **Install** (needs HTTPS or localhost): Chrome on Android or a computer shows "Install CareConnect" on Home; it opens on Home, full screen, with the CareConnect icon. On an iPhone the card shows Share → Add to Home Screen instead. "Not now" (×) hides it on that device
- Offline: with the app installed (or a page open once), turn off the connection and open a page: "You're offline", in English and Urdu, with Try again. Pages themselves are never kept on the device
- Top bar greets the patient by name with today's date
- **Find a doctor filters**: gender, Sehat Card, Video and a highest-fee slider; they combine, stay through a name search and are in the address. With Video on, the slider and the cards mean the video fee. Sehat Card lists practices whose payer cover rules have Sehat Card paying towards consultations
- **Booking** (Find a doctor → a doctor → a clinic): a 7-day strip with how many times are open each day, opening on the first day that has some. A day with none offers the waitlist. The arrows turn the week, and the date field still takes any date
- **Pre-visit form**: offered after booking, on each upcoming appointment and on Home. Pick "Chest pain" (or any under "Any of these right now?"): a red warning to call 1122 shows at once and stays through sending. Medical history starts from the medical summary. The answers can be changed until the visit is over
- **Pre-visit form reminders** (needs no migration): a visit without a form gets "Please fill in the pre-visit form" the day before (with the evening reminders, `GET /internal/cron/reminders`) and 2 hours before (`GET /internal/cron/reminders-2h`), each once, as its own message next to the appointment reminder. Notifications shows it with **Fill in the form**. Sending the form stops the next one. It follows the appointment-reminder setting and both sets of quiet hours; if quiet hours would hold the 2-hour one until the visit has started, it isn't sent

- **Lab reports** (needs migration 0069): open Bilal's lipid profile. Each value has the lab's range, High, Low or Normal, and a line on what the test is; the doctor's note is at the top. Print or save as PDF leaves out the sidebar
- **Medicines**: "Take" checks a dose off, press again to undo. "Remind me to refill" asks how many are left; from 5 days before they run out it shows as low. What's left assumes every due dose was taken. The reminder itself goes out once a day from `GET /internal/cron/refill-reminders` (see docs/staging-cron.md), once per count. The day before one runs out (needs migration 0078) a second one says it runs out tomorrow, and mentions any others running low in the same message. Counting again starts both over. To see it: count 1 left of a once-a-day medicine, then call the route
- **Emergency** (red button in the top bar, every patient page): 1122 and 115, the nearest emergency department, send my location (from the person's own phone), an emergency contact, and the medical ID of each family member. Don't press the call buttons on a real phone
- **Notification preferences** (on Notifications): appointment reminders, medicines running low, new lab reports; SMS, WhatsApp or email (one has to stay on); own quiet hours. Bookings, changes and cancellations always go out
- **Bills** (needs migration 0070): sign in as Bilal. A visit he's checked in to, his own or his family's, shows with the balance so far; so does one the desk sent to the app (Front desk → Billing → Patient's app). Bills are grouped by person, with Pay all, a pay button per person with more than one, and one per bill. JazzCash or Easypaisa: the mobile is filled in from the profile; Open the test phone and approve with any MPIN but 0000 (declines). Card goes to the sandbox card page: 4242 4242 4242 4242 or 5555 5555 5555 4444 pay, 4000 0000 0000 0002 is declined, 4000 0000 0000 9995 has no money; any future expiry and CVC, then the code 123456. Sehat Card checks the household's CNIC (in the sandbox every CNIC is enrolled except one ending in 0; Bilal has no CNIC in the demo, so add one on Home under his details) and, where the practice's cover rules include Sehat Card, puts the covered part on a claim. Paid recently lists the last 90 days. The fee (1.5%, borne by the practice) and both sandboxes are placeholders; `PAYMENT_GATEWAY=none` and `SEHAT_CARD_GATEWAY=none` turn them off

**Refunds and paying at booking** (needs migrations 0072 then 0073, applied separately)
- Owner → Team: each receptionist and billing person has a new **Refunds** permission, off. Without it Front desk → Billing shows no refund buttons and says someone with the Refunds permission can give it back; turn it on for Imran Ali and the buttons appear
- A bill Bilal paid in the app: Refund offers "Back to their JazzCash" (whole amount, no drawer) or cash. Day close shows "refunded through the app" on its own line
- Owner → Audit trail → Refunds: every refund (amount, method, receipt, reason) and every refused one
- Owner → Working hours: tick "Paid when booked" for Video and save
- As Bilal, book that doctor's Video visit: the visit type says "Paid when you book", and booking goes to a pay page with a 10-minute countdown. Pay with JazzCash (test phone) or a card; once approved it moves on to Appointments, booked and "Paid Rs … by JazzCash"
- Book again and don't pay: Appointments shows "Pay now" and the time it's held until. After it lapses it's cancelled "Not paid in time" and the slot is free again
- Cancel a paid visit before the cancellation window: it says it goes back in full, and the list shows the refund. Inside the window the app refuses; the clinic cancelling it refunds it too

**Video and audio calls** (needs migrations 0074 and 0075; see docs/video-calls.md)
- A video or audio visit that's booked or checked in shows **Join call** on the patient's Appointments and Home, and on the doctor's own row in the dashboard's queue. The call opens 15 minutes before the visit and closes an hour after it ends; earlier, the page says when it opens
- Try it in two browsers (or a normal and a private window) on one computer: Bilal on Appointments → Join call, Dr. Ayesha on Dashboard → Join call. Allow the camera and microphone. Either can join first; the other sees "Waiting for …" until then
- In the call: mute, camera off (not for audio visits), leave; leaving shows "… left the call" on the other side, and Join again reconnects. Reloading the page and joining again reconnects too. The doctor has Open record (new tab)
- Mute: the ring on the mic button stops moving and the other side shows "Muted". Settings (gear) lists microphones, cameras and speakers; switching one keeps the call going
- Share screen (pick a window or tab): the other side sees it with "… is sharing their screen"; Stop sharing, or the browser's own bar, brings the camera back. It works in an audio visit too
- Audio only (video visits): both pictures go, the other side sees "… switched to audio only", and Back to video brings them back
- Signal bars at the top right say Good, Fair or Weak connection (hover for the numbers). Two windows on one computer always show Good (DevTools throttling doesn't slow calls). To see Weak, join from a phone and walk away from the Wi-Fi: the other side is told, and after a few seconds the phone is offered audio only
- Owner → Audit trail: each join is listed as "Joined call" with the patient
- Someone else's visit, an in-person visit or a cancelled one: the page explains and there's no call
- **Caregiver**: in the call, the person-plus button → a name and an email → Send link. Locally the email lands in Mailpit; the panel also shows the link (sandbox), Copy it into a third (private) window. It joins without signing in, and everyone sees a tile for them. A third invite is refused. The trash button removes them: their window says they were taken out and the link stops working
- **Doctor's tabs**: Patient, Labs, Notes, Prescription and Summary sit beside the call. Labs shows the lab reports once the note is started. Write and sign the note in Notes without leaving; Summary then offers Send summary
- **Recording** (owner → Security → "Record video consults, with consent" on first): the doctor's red record button, once the patient is in. Everyone else is asked; one Don't allow and nothing records. When all allow, everyone sees REC; anyone can stop it. The doctor sees "The recording is saved with the visit", and Summary (and the clinical notes page) lists it with who agreed and a Play button. Switched off: no record button
- **End call** (doctor): asks first, then ends it for everyone and opens Summary. The patient sees "Dr … ended the call" with Your visit; joining again is refused until the doctor opens the call again
- **Live transcript** (needs migration 0081; Chrome or Edge): under the call, "You speak" Urdu or English (the globe button switches too), and the other side sees "Bilal Ahmed: Urdu". The doctor's Start transcript asks everyone in the call; one Don't allow and nothing starts. Once all allow, it says Listening: each person's own words appear as captions over the other side's picture (the CC button hides them) and in the transcript, Urdu right to left. Muted, it pauses. Anyone can Stop transcript; someone joining or the doctor ending the call stops it too. Clinical notes (and the call page's side) then list it under Call transcripts with who agreed. No translation yet: each line is kept as it was spoken. The speech goes to the browser's own speech service (Google's in Chrome); Firefox and Safari can't caption their own speaker but still see the others'
- **AI notes** (needs migrations 0082 and 0083): Dr. Ayesha (owner) → AI notes turns them on for the branch; until then the tab says they're off. After a call with a saved transcript, the doctor's call page has an AI notes tab (after Labs). It counts the saved lines; Draft note sorts them into Subjective, Objective, Assessment and Plan, with the pre-visit answers and the history chips in Subjective and the visit's vitals at the top of Objective. Locally this is the built-in outline (the chip says Outline · from transcript): no model, nothing leaves the server, and the doctor's own lines are kept word for word. Change any section; Regenerate asks first once you have. Accept & add to record adds it below what's in the note (the first line of Assessment becomes the diagnosis if there isn't one) and opens the Notes tab, which saves it as if typed; the doctor still signs. A signed note can't take a draft. Owner → Audit trail: each view, draft and acceptance. Write it yourself gives the four sections empty (vitals in Objective) for when drafting fails, takes too long or isn't set up. The owner's AI notes page counts this and last month's attempts: drafted, written by hand, failed, took too long, average time, characters in and out (no text). To see a time-out, run a service that never answers, e.g. `node -e "require('http').createServer(r=>r.resume()).listen(3999)"`, and start with `SOAP_DRAFTER=http SOAP_DRAFTER_URL=http://127.0.0.1:3999 SOAP_DRAFTER_TIMEOUT_MS=2000 pnpm dev:local`: Draft note gives up after two seconds and offers Write it yourself; the API logs only `http timed_out after … ms`. `SOAP_DRAFTER=none` leaves only writing by hand; in production it's that until set, and a language-model provider is one class in `apps/api/src/modules/soap-drafts/soap-drafter.ts`

**Scheduled emails** (needs migrations 0079 and 0080)
- Sign in as Dr. Ayesha → Scheduled emails (anyone with "Message patients"; billing staff don't see it). Search "Bilal" under To and add him; only patients who have visited this branch come up
- Pick a template, or write your own: {name} becomes each patient's name, and the preview shows exactly what goes, signed with your name and the clinic's
- Schedule (Pakistan time, up to 90 days ahead): it's listed as Scheduled. Preview shows the copy and each recipient (Waiting, Sent, Failed, App only, or held until their quiet hours end). Cancel send stops every copy not yet gone; one already sent can't be cancelled
- Send now: listed as Sent, and Bilal's Notifications shows "Message from your clinic". A waiting or cancelled one never shows there
- A patient who turned email off (and has a mobile) gets it only in the app; if nobody can get the email, it's refused
- Locally no email goes out: `pnpm dev:local` blanks SMTP, so email copies show as Failed ("could not be sent"). Scheduled ones go out from the release job, which local timers don't run: call `GET /internal/cron/notifications` with `Authorization: Bearer <CRON_SECRET>` (start with e.g. `CRON_SECRET=local pnpm dev:local`)
- Owner → Audit trail: each email written and each cancel
- Also send as SMS (needs migration 0080): patients with a mobile number get a text too, subject first, up to 600 characters. The list says Email + SMS and Preview shows each SMS. SMS stays off until `SMS_PROVIDER=pk` and the three `PK_SMS_*` keys are set (or the `TWILIO_*` keys), so locally each text shows "SMS not sent: This channel isn't set up"

**Delivery problems** (needs migration 0080)
- Dr. Ayesha → Delivery problems: what didn't reach this branch's patients in the last 14 days, with the patient, the message, the channel and why (hover for the provider's own code)
- Messages never tried (no app on the phone, no number or address, a channel not set up) are only counted under the table
- A held reminder for a visit that was cancelled meanwhile is marked cancelled, not failed, and isn't listed. Billing staff don't see the page

**Secure chat** (needs migration 0077; see docs/secure-chat.md)
- As Bilal, Messages → New conversation: about yourself, to Khan Skin Clinic, write and Send request. It opens the conversation with "Waiting for the clinic"
- In another browser as Dr. Ayesha: Messages has a badge, and the inbox shows the request. Open it, Accept, reply. Bilal's window shows the reply without reloading; after he scrolls to it, Dr. Ayesha's message shows "Read"
- Attach a photo and a PDF from each side; Open shows them. A .txt renamed to .pdf is refused, and so is a PDF over 4 MB
- A conversation about Ayaan (son): the inbox marks it Caregiver, and the side panel says who wrote it
- Mark as closed, then Reopen. Bilal can't write while it's closed. Decline a new request: Bilal is notified (Notifications → Open the conversation)
- As Usman Tariq (junior doctor), only assigned patients' conversations show. As Imran Ali (billing), there's no Messages
- Owner → Audit trail lists opening conversations, messages, decisions and file downloads
- Search the inbox by patient name, and try each filter

**Partner portal:** /partner shows the frame and an overview. There are no partner accounts yet.

**UI kit:** /ui-kit has every shared component. Use Light / Dark at the top;
open the modal and drawer in dark too.

**Every screen, also:**
- Urdu from the language menu: everything flips right to left, sidebar on the right
- Phone width (browser dev tools, ~390px): sidebar becomes a strip across the top, no sideways scrolling

**No patient data in logs:** the API's logger takes query values, Postgres's quoted values, email addresses, phone numbers and CNICs out of every line (`apps/api/src/common/logging/redacting-logger.ts`), errors log the path without its query, and the web dev server no longer prints Server Function arguments. A failed note save shows `params: [redacted]` in the API terminal.

## Automated tests

With local Supabase running:

```bash
pnpm test                                   # unit tests, all apps
pnpm --filter @careconnect/api test:e2e     # API against the local database
pnpm build && pnpm lint && pnpm typecheck
```

The e2e tests use the same local database as `pnpm dev:local`. They create
their own users and don't depend on the demo data.

## When something goes wrong

- **"Docker isn't running"**: start Docker Desktop and wait for it to finish starting.
- **"Port 3000 is already in use"** or **"Another next dev server is already
  running"**: another `pnpm dev` is running. Stop it first (Next.js allows only
  one dev server per app). If something else needs those ports, pick others:
  `WEB_PORT=3100 API_PORT=3101 pnpm dev:local`.
- **"Invalid or expired token" after signing in**: the web app and API are
  talking to different databases, usually because they were started with plain
  `pnpm dev` (which uses the `.env` files, i.e. staging). Use `pnpm dev:local`.
- **Demo data fails to load after pulling new migrations**: `pnpm dev:local --reset`.
- **Migration 0039 stops with "pair(s) of active appointments overlap"**: the
  database now refuses double bookings, and some already exist. Find them
  (Supabase Studio → SQL editor):
  ```sql
  select a.id, b.id, a.scheduled_start, b.scheduled_start
  from appointments a join appointments b
    on b.practitioner_id = a.practitioner_id and b.branch_id = a.branch_id and b.id > a.id
   and b.scheduled_start < a.scheduled_end and a.scheduled_start < b.scheduled_end
  where a.status in ('booked', 'checked_in') and b.status in ('booked', 'checked_in');
  ```
  Cancel or move one of each pair, then run the migration again. Locally,
  `pnpm dev:local --reset` also works.
- **A demo account's password is wrong**: run `pnpm dev:local --seed` to reset the demo accounts.
- **No email in Mailpit**: Supabase reads `config.toml` only when it starts; run `supabase stop`, then `pnpm dev:local`.
