import {
  assignPatientSchema,
  attachVaultRecordSchema,
  checkInAppointmentSchema,
  createClinicSchema,
  createPractitionerLeaveSchema,
  createScheduleBlockSchema,
  inviteStaffSchema,
  moveVisitStageSchema,
  notifyDelaySchema,
  setDoctorStatusSchema,
  createTaskSchema,
  listTasksSchema,
  taskDoneSchema,
  updateTaskSchema,
  acknowledgeAlertSchema,
  alertDefaultsSchema,
  saveAlertRuleSchema,
  saveDashboardSchema,
  recordVitalsSchema,
  vitalTargetsSchema,
  addPatientSchema,
  patientListQuerySchema,
  savePatientSearchSchema,
  patientSubjectSchema,
  dismissDuplicateSchema,
  mergePatientsSchema,
  updatePatientCareSchema,
  updatePatientIdentitySchema,
  updateSecuritySettingsSchema,
  upsertMedicalSummarySchema,
  upsertPractitionerClinicSchema,
  updateQuietHoursSchema,
} from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';

export class CreateClinicDto extends createZodDto(createClinicSchema) {}
export class UpsertPractitionerClinicDto extends createZodDto(
  upsertPractitionerClinicSchema,
) {}
export class CreatePractitionerLeaveDto extends createZodDto(
  createPractitionerLeaveSchema,
) {}
export class InviteStaffDto extends createZodDto(inviteStaffSchema) {}
export class CheckInAppointmentDto extends createZodDto(
  checkInAppointmentSchema,
) {}
export class MoveVisitStageDto extends createZodDto(moveVisitStageSchema) {}
export class SetDoctorStatusDto extends createZodDto(setDoctorStatusSchema) {}
export class NotifyDelayDto extends createZodDto(notifyDelaySchema) {}
export class UpsertMedicalSummaryDto extends createZodDto(
  upsertMedicalSummarySchema,
) {}
export class AssignPatientDto extends createZodDto(assignPatientSchema) {}
export class UpdateSecuritySettingsDto extends createZodDto(
  updateSecuritySettingsSchema,
) {}
export class RecordVitalsDto extends createZodDto(recordVitalsSchema) {}
export class VitalTargetsDto extends createZodDto(vitalTargetsSchema) {}
// fileName/mimeType come from the uploaded file itself (multer), not a
// separately-typed form field — see ClinicController.attachRecord and
// VaultController.upload's identical pattern.
export class AttachVaultRecordDto extends createZodDto(
  attachVaultRecordSchema.omit({ fileName: true, mimeType: true }),
) {}
export class UpdatePatientCareDto extends createZodDto(
  updatePatientCareSchema,
) {}
export class UpdatePatientIdentityDto extends createZodDto(
  updatePatientIdentitySchema,
) {}
export class MergePatientsDto extends createZodDto(mergePatientsSchema) {}
export class DismissDuplicateDto extends createZodDto(dismissDuplicateSchema) {}
export class PatientListQueryDto extends createZodDto(patientListQuerySchema) {}
export class AddPatientDto extends createZodDto(addPatientSchema) {}
export class PatientSubjectDto extends createZodDto(patientSubjectSchema) {}
export class UpdateQuietHoursDto extends createZodDto(updateQuietHoursSchema) {}
export class CreateScheduleBlockDto extends createZodDto(
  createScheduleBlockSchema,
) {}
export class SaveAlertRuleDto extends createZodDto(saveAlertRuleSchema) {}
export class AlertDefaultsDto extends createZodDto(alertDefaultsSchema) {}
export class AcknowledgeAlertDto extends createZodDto(acknowledgeAlertSchema) {}
export class SaveDashboardDto extends createZodDto(saveDashboardSchema) {}
export class ListTasksDto extends createZodDto(listTasksSchema) {}
export class CreateTaskDto extends createZodDto(createTaskSchema) {}
export class UpdateTaskDto extends createZodDto(updateTaskSchema) {}
export class TaskDoneDto extends createZodDto(taskDoneSchema) {}
export class SavePatientSearchDto extends createZodDto(
  savePatientSearchSchema,
) {}
