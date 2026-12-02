-- Staff permissions move from the old 9 keys to the plan's 11 (see
-- ROLE_PERMISSION_CEILING in packages/shared-types):
--
--   viewRecords, editRecords, writePrescriptions, signWithoutCosign,
--   manageSchedule, acceptAppointmentRequests, messagePatients,
--   billingPayments, runCampaigns, exportData, manageTeam
--
-- branch_staff.revoked_permissions holds what the owner switched off for a
-- person. Converting it never gives anyone more than they had: a new
-- permission is revoked if any old one it absorbs was revoked.
--
--   viewPatientList   -> viewRecords and manageSchedule (both now open the
--                        patient list)
--   viewRecords       -> viewRecords
--   viewTodayQueue,
--   checkInPatients   -> manageSchedule
--   clinicalNotes     -> editRecords and writePrescriptions
--   recordVitals,
--   attachRecords     -> editRecords
--
-- Receptionists also get viewRecords switched off: they can now be allowed
-- to read clinical records, but only once the owner turns it on.

-- Retired in favour of junior_doctor at the app level; any left become
-- nurses, the role that now records vitals.
update branch_staff set role = 'nurse' where role = 'assistant';

alter table branch_staff drop constraint clinic_staff_revoked_permissions_valid;

update branch_staff s
set revoked_permissions = array(
  select distinct p
  from unnest(array[
    case when s.role = 'receptionist'
           or s.revoked_permissions && array['viewPatientList', 'viewRecords']
         then 'viewRecords' end,
    case when s.revoked_permissions && array['viewPatientList', 'viewTodayQueue', 'checkInPatients']
         then 'manageSchedule' end,
    case when s.revoked_permissions && array['clinicalNotes', 'recordVitals', 'attachRecords']
         then 'editRecords' end,
    case when s.revoked_permissions && array['clinicalNotes']
         then 'writePrescriptions' end
  ]) as p
  where p is not null
  order by p
)
where s.role <> 'owner';

-- The old check listed 7 of the 9 keys, so revoking recordVitals or
-- attachRecords failed in the database. This one lists all 11.
alter table branch_staff
  add constraint branch_staff_revoked_permissions_valid check (
    revoked_permissions <@ array[
      'viewRecords', 'editRecords', 'writePrescriptions', 'signWithoutCosign',
      'manageSchedule', 'acceptAppointmentRequests', 'messagePatients',
      'billingPayments', 'runCampaigns', 'exportData', 'manageTeam'
    ]::text[]
  );
alter table branch_staff
  rename constraint clinic_staff_owner_no_overrides to branch_staff_owner_no_overrides;

-- Vitals: written by the roles that hold editRecords, instead of owner and
-- the retired assistant.
drop policy vitals_assistant_owner_write on vitals;
create policy vitals_staff_write on vitals for all
  using (exists (
    select 1 from appointments a
    join branch_staff cs on cs.branch_id = a.branch_id
    where a.id = vitals.appointment_id
      and cs.user_id = auth.uid()
      and cs.status = 'active'
      and cs.role in ('owner', 'doctor', 'junior_doctor', 'nurse')
  ))
  with check (exists (
    select 1 from appointments a
    join branch_staff cs on cs.branch_id = a.branch_id
    where a.id = vitals.appointment_id
      and cs.user_id = auth.uid()
      and cs.status = 'active'
      and cs.role in ('owner', 'doctor', 'junior_doctor', 'nurse')
  ));
