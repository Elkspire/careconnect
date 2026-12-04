-- Doctor, nurse and billing roles, from the plan's Team & access matrix
-- (resources/1-clinic-dashboard/26-team-roles-permissions.png). Kept apart
-- from 0029: Postgres can't use a new enum value in the same transaction
-- that adds it.
alter type clinic_staff_role add value if not exists 'doctor';
alter type clinic_staff_role add value if not exists 'nurse';
alter type clinic_staff_role add value if not exists 'billing';
