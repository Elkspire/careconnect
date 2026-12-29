# Secure chat

Patients write to a clinic they've booked with, about themselves or
a family member on their account (the "caregiver" case). Clinic staff
reply from a shared inbox. New messages show up live through Supabase
Realtime, and attachments are stored encrypted.

## Who can talk to whom

- **Patients** start a conversation from Messages → New conversation. They
  pick who it's about (themselves or a family member) and whether it goes
  to the whole clinic or to a doctor they've seen there. Only clinics with
  an appointment on their account are offered, and only doctors they've
  had one with. Anything else gets 404 `not_your_clinic`.
- Only one open conversation per patient, person, clinic and doctor. A
  second one gets 409 `chat_already_open` with the open conversation's id,
  and the web app takes them there.
- **Clinic staff** with the `messagePatients` permission (owner, doctor,
  junior doctor, nurse and receptionist can have it; billing can't) share
  one inbox per clinic. Junior doctors see only their assigned patients.
- A new conversation is a **request**. Staff Accept it (then both sides
  can write) or Decline it. An open conversation can be Marked as closed
  and Reopened. The patient can keep adding messages while a request
  waits, but not after it's declined or closed.
- Staff can't start conversations yet.

## Encryption

The API encrypts message text, file names and file contents with
AES-256-GCM before storing them. Each value has its own random IV and is
bound to its conversation (and file path), so it can't be copied into
another conversation. The database and storage bucket hold only
ciphertext.

This is **encryption at rest by the API, not end-to-end**: the API
decrypts for whoever is allowed to read. The app says "stored encrypted",
never "end-to-end".

`CHAT_ENCRYPTION_KEYS` holds the keys: `<id>:<base64 32-byte key>`,
comma-separated. The first key encrypts and any listed key decrypts.

- Make one: `openssl rand -base64 32`, then set e.g. `k1:<that value>`.
- Rotate: put the new key first (`k2:…,k1:…`). Old messages stay
  readable. Keep the old key while anything still uses it.
- Unset locally: a fixed dev key. With `NODE_ENV=production` (Vercel
  staging too) an unset or malformed value, or the dev key, turns chat off
  (503 `chat_not_set_up`). **Set it on staging and production.**
- Losing a key makes the messages it encrypted unreadable. They show as
  "This message can't be shown".

## Attachments

- One file per message: PDF, JPEG, PNG or WebP, checked from the file's
  first bytes, not its name (415 `chat_file_type`).
- Up to 4 MB (413 `chat_file_too_big`). Vercel functions accept request
  bodies only up to 4.5 MB, so larger files would fail before reaching the
  API. The browser shrinks photos to fit first, which also removes their
  location and other metadata. A PDF over 4 MB has to be made smaller by
  the patient.
- Stored encrypted in the private `chat-files` bucket. Downloads go
  through the API (and the web app's file route), never a storage URL.

## Live updates

Three private Realtime topics. Each carries only an empty "changed"
signal, and the browser then asks the API for what's new:

- `chats:<userId>`: the patient's list
- `chat-inbox:<clinicId>`: the clinic's inbox
- `chat:<threadId>`: one conversation

A trigger on `chat_threads` sends them (every message updates its
conversation). The `can_watch_chat` function in migration 0077 decides who
may listen: the patient for their own topics, and staff with
`messagePatients` (junior doctors only for assigned patients). The browser
also checks again when the tab becomes visible and every 30 seconds while
it is, in case a signal is missed.

## Audit trail and notifications

- Audited: staff opening a conversation, sending, accepting, declining,
  closing, reopening, and downloading a file.
- Patients are told about the first unread clinic reply, and when a
  request is declined. These follow their notification settings.
- The addressed doctor (or else the owners) gets an in-app notice of a new
  request.
- No notification contains message text or file names.

## Endpoints

Patient (`/chats`): list, `unread`, `contacts`, start, `:id`,
`:id/messages?after=`, send (multipart, field `file`), `:id/read`,
`:id/messages/:messageId/file`.

Clinic (`/clinics/:clinicId/chats`, `messagePatients`): inbox
(`?filter=all|requests|patients|caregivers|closed&q=`), `unread`, `:id`,
`:id/messages?after=`, send, `accept`, `decline`, `close`, `reopen`,
`:id/read`, `:id/messages/:messageId/file`.

## Going live

1. Apply migration `0077_secure_chat.sql` (tables, the `chat-files`
   bucket, the Realtime policy and trigger).
2. Set `CHAT_ENCRYPTION_KEYS` on the API (staging and production get
   different keys) and keep a copy somewhere safe.
