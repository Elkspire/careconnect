-- Video and audio visits through a managed WebRTC provider.
--
-- The API gives each video or audio visit's patient and doctor a short-lived
-- session token for that visit's room, and only near the visit's time.
-- Until a real provider is chosen, the sandbox stands in for it: the two
-- browsers connect to each other directly, and the setup messages
-- (offer, answer, network candidates) pass through this table. The media
-- itself never touches our servers.
--
-- Messages only matter for a few seconds; each new one clears the room's
-- messages older than two hours.

create table video_signals (
  id bigint generated always as identity primary key,
  room text not null,
  -- The sender's identity in the room (their user id).
  sender text not null,
  kind text not null check (kind in ('hello', 'here', 'offer', 'answer', 'ice', 'bye')),
  payload jsonb,
  created_at timestamptz not null default now()
);

create index video_signals_room_idx on video_signals (room, id);

alter table video_signals enable row level security;
