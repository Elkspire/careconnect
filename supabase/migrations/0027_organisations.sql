-- Clinics become branches of organisations, so labs, pharmacies and the
-- platform itself fit the same model as clinics:
--
--   organisations  who: a clinic practice, a lab, a pharmacy, or CareConnect
--     branches     where: each physical location (the old clinics rows)
--
-- Every table that pointed at a clinic now points at a branch (clinic_id ->
-- branch_id), and clinic_staff becomes branch_staff. Ownership moves from
-- the clinic to its organisation.
--
-- Existing rows: each clinic becomes one 'clinic' organisation with that
-- clinic as its only branch. The organisation reuses the clinic's id and
-- slug, and the branch keeps both, so every link, foreign key and URL still
-- works. Clinics that are really branches of one practice can be merged
-- later by pointing their organisation_id at the same organisation.
--
-- The API keeps calling a branch a "clinic" (apps/api schema.ts maps the
-- new names), since every branch it serves today belongs to a clinic.

create type organisation_type as enum ('clinic', 'lab', 'pharmacy', 'platform');

create table organisations (
  id uuid primary key default gen_random_uuid(),
  type organisation_type not null,
  name text not null,
  slug text not null unique,
  -- The practitioner who runs a clinic practice. Labs, pharmacies and the
  -- platform aren't owned by a practitioner.
  owner_practitioner_id uuid references practitioners (id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint organisations_clinic_has_owner check (type <> 'clinic' or owner_practitioner_id is not null)
);
create index organisations_owner_idx on organisations (owner_practitioner_id);
create index organisations_type_idx on organisations (type);

alter table organisations enable row level security;
create policy organisations_select_public on organisations for select using (true);
create policy organisations_write_own on organisations for all
  using (owner_practitioner_id = auth.uid())
  with check (owner_practitioner_id = auth.uid());

-- CareConnect itself. Platform admins (platform_admins) work for it.
insert into organisations (id, type, name, slug)
values ('00000000-0000-0000-0000-00000000c0de', 'platform', 'CareConnect', 'careconnect');

-- ---- clinics -> branches ----
alter table clinics rename to branches;
alter table branches add column organisation_id uuid references organisations (id) on delete cascade;

insert into organisations (id, type, name, slug, owner_practitioner_id, created_at)
select
  id, 'clinic', name,
  -- Clinic slugs are unique among themselves; only the platform's could clash.
  case when slug = 'careconnect' then slug || '-clinic' else slug end,
  owner_practitioner_id, created_at
from branches;

update branches set organisation_id = id;
alter table branches alter column organisation_id set not null;
create index branches_organisation_idx on branches (organisation_id);

-- Policies that checked clinics.owner_practitioner_id now ask the branch's
-- organisation, before that column goes.
drop policy clinics_write_own on branches;
create policy branches_write_own on branches for all
  using (exists (
    select 1 from organisations o
    where o.id = branches.organisation_id and o.owner_practitioner_id = auth.uid()
  ))
  with check (exists (
    select 1 from organisations o
    where o.id = branches.organisation_id and o.owner_practitioner_id = auth.uid()
  ));
alter policy clinics_select_public on branches rename to branches_select_public;

alter table clinic_staff rename to branch_staff;
drop policy clinic_staff_select on branch_staff;
drop policy clinic_staff_write_by_owner on branch_staff;

alter table branches drop column owner_practitioner_id;
alter index clinics_city_area_idx rename to branches_city_area_idx;

-- ---- clinic_id -> branch_id ----
-- Renames carry through to indexes, foreign keys and the RLS policies
-- that use these columns.
alter table appointments rename column clinic_id to branch_id;
alter table audit_log rename column clinic_id to branch_id;
alter table branch_staff rename column clinic_id to branch_id;
alter table patient_assignments rename column clinic_id to branch_id;
alter table practitioner_clinic rename column clinic_id to branch_id;
alter table practitioner_leave rename column clinic_id to branch_id;
alter table waitlist_entries rename column clinic_id to branch_id;

create policy branch_staff_select on branch_staff for select
  using (
    user_id = auth.uid()
    or exists (
      select 1 from branches b join organisations o on o.id = b.organisation_id
      where b.id = branch_staff.branch_id and o.owner_practitioner_id = auth.uid()
    )
  );
create policy branch_staff_write_by_owner on branch_staff for all
  using (exists (
    select 1 from branches b join organisations o on o.id = b.organisation_id
    where b.id = branch_staff.branch_id and o.owner_practitioner_id = auth.uid()
  ))
  with check (exists (
    select 1 from branches b join organisations o on o.id = b.organisation_id
    where b.id = branch_staff.branch_id and o.owner_practitioner_id = auth.uid()
  ));
