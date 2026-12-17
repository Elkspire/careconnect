-- Nurses and junior doctors can add a medicine to a patient's list, but it
-- waits for a doctor: the patient doesn't see it, and nothing counts it as
-- missed, until someone with "Sign without co-sign" confirms it. Medicines
-- already on the list stay as they are.

alter table medications
  add column awaiting_confirmation boolean not null default false,
  add column confirmed_by uuid references auth.users (id) on delete set null,
  add column confirmed_at timestamptz,
  add constraint medications_confirmed_once
    check (not (awaiting_confirmation and confirmed_at is not null));

create index medications_awaiting_idx on medications (branch_id)
  where awaiting_confirmation and stopped_at is null;

-- Added, confirmed or removed: the branch's Today page reloads (0038).
create trigger medications_added_signal
  after insert on public.medications
  for each row when (new.awaiting_confirmation)
  execute function public.signal_queue_change();
create trigger medications_decided_signal
  after update on public.medications
  for each row when (
    old.awaiting_confirmation
    and (not new.awaiting_confirmation or old.stopped_at is distinct from new.stopped_at)
  )
  execute function public.signal_queue_change();
