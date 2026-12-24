# Video and audio calls

Video and audio visits are held as a call between the visit's patient and
its doctor. The API decides who may join and when, and hands out a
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
- Kinds: `hello` on joining; the patient answers the doctor's `hello` with
  `here`; the doctor then sends an `offer`, the patient an `answer`, and
  both send `ice` candidates; `bye` on leaving. Offers and answers carry a
  round number so a stale answer from an earlier round is ignored.
- Each side reads only what came after its own `hello`, never its own.
  Messages are kept in `video_signals` (migration 0074) and cleared after
  two hours.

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

Mute, camera, sharing, audio only and the rating go between the two
browsers over a WebRTC data channel in the call itself, not through the
API.

## Adding a real provider

Implement `VideoProvider` (`apps/api/src/modules/video/video-provider.ts`):
`createSession` returns the provider's token, its server `url`, and when
the token runs out. Pick it in `videoProviderFactory` by `VIDEO_PROVIDER`.
On the web, `CallRoom` (`components/call/call-room.tsx`) branches on
`provider`: add the provider's client there. The join rules, renewal and
audit stay as they are.
