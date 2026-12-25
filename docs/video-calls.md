# Video and audio calls

Video and audio visits are held as a call between the visit's patient and
its doctor, with up to two caregivers invited by email. The API decides who may join and when, and hands out a
short-lived session token for the visit's room. A managed WebRTC provider
carries the call. Until one is chosen, a sandbox stands in for it.

## Who may join, and when

`POST /video/appointments/:appointmentId/session` (signed in), body
`{ "renew": true }` optional.

- Only the visit's doctor and its patient: the account holder, for a
  family member's visit too. Anyone else gets 404, as if there were no
  such visit.
- Only video and audio visits (409 `not_a_call`), booked or checked in
  (409 `call_closed` otherwise).
- From 15 minutes before the visit (409 `call_not_open`, with `opensAt`)
  until an hour after its scheduled end (409 `call_closed`). The numbers
  are `CALL_OPENS_BEFORE_MS` and `CALL_CLOSES_AFTER_MS` in shared-types.
- 503 `video_not_set_up` when there's no provider.
- Once the doctor has ended the call, 409 `call_ended` for the patient
  (and caregivers). The doctor can join again, which opens it again.

The answer has the provider's name and token, when it runs out, the room
(`visit-<appointmentId>`), the caller's role, whether it's audio only, and
the visit's details. The doctor also gets the patient's record ids.

Tokens last 10 minutes (`CALL_TOKEN_TTL_SECONDS`). The call page asks for a
new one a minute before, with `renew`, which checks the rules again.
A token is only needed to join: once the call is up it carries on, but
nobody new can join after the call closes.

Each join (not a renewal) is on the clinic's audit trail as a view of
`video_call`, with the patient: "Joined call".

## The sandbox

`VIDEO_PROVIDER` unset is the sandbox everywhere but production (`none`
there). The sandbox token is an HS256 JWT signed with
`SANDBOX_VIDEO_SECRET` (a fixed test secret locally, random each start in
production if unset).

The two browsers connect to each other directly. Their setup messages
pass through the API:

- `POST /video/sandbox/signals` `{ kind, payload }` and
  `GET /video/sandbox/signals?after=<id>`, with the call token as
  `Authorization: Bearer`. Public to the sign-in check; the token is the
  permission and names the room. 401 `call_token_invalid` for a forged or
  run-out token, 404 unless the sandbox is the provider.
- Each pair of people has its own connection (a mesh: at most four
  people). Kinds: `hello` on joining, to everyone; whoever hears it
  answers `here` to the newcomer; of each pair, the higher rank (doctor,
  then patient, then caregiver) sends the `offer`, the other an `answer`,
  and both send `ice` candidates; `bye` on leaving. `answer`, `ice` and
  `here` carry `to`, so only that person gets them. Offers and answers
  carry a round number so a stale answer from an earlier round is ignored.
- The API itself adds `end` (the doctor ended the call) and `removed` (to
  a caregiver who was taken out). A removed caregiver's token stops
  working: 403 `call_guest_removed`.
- Each person reads only what came after their own `hello`, never their
  own, and only messages for everyone or for them. Messages are kept in
  `video_signals` (migrations 0074, 0075) and cleared after two hours.
- If a connection hasn't come back 10 seconds after dropping, the side that offers sends
  a new offer, and keeps trying while it's offline. Polling and token renewal carry on
  through a dropped network.

Media never touches our servers. There's no TURN relay, so two networks
that block direct connections won't connect. Two tabs, or devices on one
network, always do. `SANDBOX_VIDEO_STUN` (comma-separated `stun:` URLs)
helps between ordinary home networks.

## In the call

The consult room is `components/call/call-room.tsx`, with its pieces in
`call-parts.tsx` and the connection rating in `lib/call-quality.ts`.

- **Mic**: mute and unmute; a ring on the mic button moves with your
  voice, so you can tell the mic works. The other side sees "muted".
- **Camera**: off stops the camera (its light goes out), not just the
  picture. Not on audio visits.
- **Settings** (gear): pick the microphone, camera and, where the browser
  allows (Chrome, Edge), the speaker. Changing them doesn't drop the call.
- **Share screen**: sends the screen in place of the camera; the camera
  comes back when sharing stops, also from the browser's own "Stop
  sharing" bar. Works in audio visits too. Most phone browsers can't share
  a screen, so the button isn't shown there.
- **Audio only**: either side can turn it on for a video visit. It stops
  your camera and the other side stops sending theirs, so a weak line
  carries only sound; a shared screen still comes through. Audio visits
  are always audio only.
- **Connection**: signal bars rate the line Good, Fair or Weak from the
  browser's own figures every 2 seconds (round trip over 300 ms or loss
  over 3% is fair; over 600 ms, over 8% or nothing arriving is weak),
  using the worse of the last two readings. Hover for the numbers. Each
  side tells the other its rating ("…'s connection is weak"), and after
  three weak readings in a row the room suggests audio only.

Mute, camera, sharing, audio only, the rating and recording requests go
between the browsers over a WebRTC data channel in the call itself, not
through the API.

## Caregivers

The patient or the doctor can invite a caregiver from the call (the
person-plus button): a name and an email. At most two
(409 `too_many_guests`).

- `POST /video/appointments/:id/guests` `{ fullName, email }`, `GET` to
  list, `DELETE /video/appointments/:id/guests/:guestId` to remove. Only
  while the call is open.
- The email (`call_guest_invite`) carries a link `/<locale>/c/<token>`.
  With the sandbox provider the answer also has the link, and the call
  shows it with Copy, so a demo works even when the email doesn't arrive.
- The link needs no sign-in: `POST /video/guests/session` `{ token }`
  (public) gives a call token with the role `caregiver`. It works only
  while the call is open and not ended. Each join is audited.
- Removing a caregiver cuts them off at once and the link stops working.
- Caregivers can't invite, record or end the call. Everyone sees who is in
  it as a tile; whoever is sharing, or the visit's other side, is shown big.

Tables: `call_guests` (migration 0075).

## Recording, only with consent

Off unless the clinic's owner switches on Security → "Record video
consults, with consent" (`recordingConsentPrompt`); 409 `recording_off`
otherwise.

1. Only the doctor asks (the record button, once the patient is in the
   call): `POST /video/appointments/:id/recordings` `{ participants }`,
   the identities of everyone else in the call. The patient must be one
   of them (409 `patient_not_here`).
2. Each of them is asked on screen, Allow or Don't allow:
   `POST /video/call/recordings/:rid/consent` `{ allowed }` with their
   call token (public). One "no" ends the request for everyone.
3. Only when everyone has said yes can it start:
   `POST /video/recordings/:rid/start` (409 `no_consent` before).
4. Anyone can stop it (consent `withdraw`, or the doctor's stop), and it
   stops when someone new joins.
5. Sound only: the doctor's browser mixes everyone's audio, records it
   (Opus, 32 kbps) and uploads it straight to the private
   `call-recordings` storage bucket with a signed upload URL
   (`/upload`), then `/finish`, which checks the file is there.

Staff with "view records" see a visit's recordings, with who agreed, on
the clinical notes page and in the call's Summary tab, and can play them
(a 5-minute link). Listing and playing are audited as `call_recording`:
`GET /clinics/:clinicId/appointments/:id/recordings` and `/:rid/url`.

Limits: the API trusts the doctor's browser for who is in the call, but
the patient must always agree. A recording is lost if the doctor's tab
closes while it is running. The bucket takes files up to 50 MB (about
three hours at this bitrate), and a hosted Supabase project's own file
size limit must allow that.

Tables: `call_recordings`, `call_recording_consents`; bucket
`call-recordings` (migration 0075).

## The doctor's side

The doctor's call page puts tabs next to the call, so nothing means
leaving it: Patient (allergies, pre-visit form, vitals), Notes (the
clinical note editor), Prescription and Summary (send the visit summary
once the note is signed, and the call's recordings). They are the same
pieces as the clinical notes page (`components/notes/note-sections.tsx`).

## Ending the call

The doctor has End call (after "End the call for everyone?"); everyone
else has Leave. `POST /video/appointments/:id/end` (doctor only, 403
otherwise) ends it for everyone, saving a recording first. The doctor's
side opens the Summary tab; the patient sees "Dr … ended the call" with
a link to their visit page, where the summary appears once sent.

Ending a call doesn't change the appointment's status or bill. A call
that connected is noted in `video_calls` (`POST .../connected`), and the
no-show job skips those visits.

## Adding a real provider

Implement `VideoProvider` (`apps/api/src/modules/video/video-provider.ts`):
`createSession` returns the provider's token, its server `url`, and when
the token runs out. Pick it in `videoProviderFactory` by `VIDEO_PROVIDER`.
On the web, `CallRoom` (`components/call/call-room.tsx`) branches on
`provider`: add the provider's client there. The join rules, renewal and
audit stay as they are.
