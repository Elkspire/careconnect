-- Each staff member's own dashboard: which widgets they see, in what order.
-- One per person, for every branch they work at. Widgets a role can't use
-- are left out when the page is drawn, not here.

create table staff_dashboards (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- [{ "widget": "alerts", "visible": true }, ...] in the order shown.
  widgets jsonb not null check (jsonb_typeof(widgets) = 'array'),
  updated_at timestamptz not null default now()
);
-- Only the API reads or writes it.
alter table staff_dashboards enable row level security;
