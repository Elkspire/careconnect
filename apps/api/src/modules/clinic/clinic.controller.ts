import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  HttpCode,
  Put,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { AuditAction } from '@careconnect/shared-types';
import { hasClinicalCriteria } from '@careconnect/validation';
import type { Request, Response } from 'express';
import { Audit } from '../../common/decorators/audit.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import {
  RequireClinicRole,
  RequireStaffPermission,
} from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { AuditLogInterceptor } from '../../common/interceptors/audit-log.interceptor';
import type { UploadedFile as ClinicUploadedFile } from '../vault/vault.service';
import {
  AssignPatientDto,
  AttachVaultRecordDto,
  CheckInAppointmentDto,
  MoveVisitStageDto,
  NotifyDelayDto,
  SetDoctorStatusDto,
  CreateClinicDto,
  CreatePractitionerLeaveDto,
  CreateScheduleBlockDto,
  InviteStaffDto,
  RecordVitalsDto,
  AcknowledgeAlertDto,
  VitalTargetsDto,
  UpsertMedicalSummaryDto,
  AddPatientDto,
  DismissDuplicateDto,
  MergePatientsDto,
  PatientListQueryDto,
  PatientSubjectDto,
  UpdatePatientCareDto,
  UpdatePatientIdentityDto,
  UpdateSecuritySettingsDto,
  UpsertPractitionerClinicDto,
  UpdateQuietHoursDto,
} from './clinic.dto';
import {
  AddMedicationDto,
  StopMedicationDto,
} from '../medications/medications.dto';
import { ScheduleDayQueryDto } from '../booking/booking.dto';
import { ClinicService } from './clinic.service';
import { SecuritySettingsService } from './security-settings.service';
import { AuditLogService } from '../audit/audit.service';
import { requestOrigin } from '../../common/util/request-origin';
import { QuietHoursService } from './quiet-hours.service';
import { ScheduleBlocksService } from './schedule-blocks.service';
import { DoctorStatusService } from './doctor-status.service';
import { WaitingRoomService } from './waiting-room.service';

@Controller('clinics')
@UseInterceptors(AuditLogInterceptor)
export class ClinicController {
  constructor(
    private readonly clinicService: ClinicService,
    private readonly securitySettings: SecuritySettingsService,
    private readonly auditLog: AuditLogService,
    private readonly quietHours: QuietHoursService,
    private readonly scheduleBlocks: ScheduleBlocksService,
    private readonly doctorStatus: DoctorStatusService,
    private readonly waitingRoom: WaitingRoomService,
  ) {}

  /** Puts a change to which records are the same patient on the branch's audit trail. */
  private recordPatientChange(
    request: Request & { clinicRole?: string },
    clinicId: string,
    action: AuditAction,
    resourceType: string,
    resourceId: string | undefined,
    patientId: string | undefined,
    metadata: Record<string, unknown>,
  ) {
    return this.auditLog.record({
      ...requestOrigin(request),
      actorUserId: request.user!.id,
      actorRole: request.clinicRole ?? 'unknown',
      action,
      resourceType,
      resourceId,
      clinicId,
      patientId,
      metadata,
    });
  }

  /** Puts a change to who can get in (staff, security) on the branch's audit trail. */
  private recordAccessChange(
    request: Request & { clinicRole?: string },
    clinicId: string,
    action: AuditAction,
    resourceType: string,
    resourceId: string | undefined,
    metadata: Record<string, unknown>,
    /** The patient it's about, if any: the trail shows their name. */
    patientId?: string,
  ) {
    return this.auditLog.record({
      ...requestOrigin(request),
      actorUserId: request.user!.id,
      actorRole: request.clinicRole ?? 'owner',
      action,
      resourceType,
      resourceId,
      clinicId,
      patientId,
      metadata,
    });
  }

  @Post()
  createClinic(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateClinicDto,
  ) {
    return this.clinicService.createClinic(user.id, body);
  }

  @Get('mine')
  listMyClinics(@CurrentUser() user: AuthenticatedUser) {
    return this.clinicService.listMyClinics(user.id);
  }

  /** The organisation's Security switches (mask numbers, auto-lock, recording consent). */
  @Get(':clinicId/security-settings')
  @RequireClinicRole('owner')
  getSecuritySettings(@Param('clinicId') clinicId: string) {
    return this.securitySettings.get(clinicId);
  }

  @Put(':clinicId/security-settings')
  @RequireClinicRole('owner')
  async updateSecuritySettings(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Param('clinicId') clinicId: string,
    @Body() body: UpdateSecuritySettingsDto,
  ) {
    const { settings, changed } = await this.securitySettings.update(
      clinicId,
      user.id,
      body,
    );
    if (Object.keys(changed).length > 0) {
      await this.recordAccessChange(
        request,
        clinicId,
        'update',
        'security_settings',
        undefined,
        { changed },
      );
    }
    return settings;
  }

  @Get(':clinicId/quiet-hours')
  @RequireClinicRole('owner')
  getQuietHours(@Param('clinicId') clinicId: string) {
    return this.quietHours.get(clinicId);
  }

  @Put(':clinicId/quiet-hours')
  @RequireClinicRole('owner')
  updateQuietHours(
    @Param('clinicId') clinicId: string,
    @Body() body: UpdateQuietHoursDto,
  ) {
    return this.quietHours.update(clinicId, body);
  }

  /** The caller's own working hours / booking settings at this clinic, or null if never set. */
  @Get(':clinicId/practitioner-config')
  @RequireClinicRole('owner')
  getPractitionerConfig(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
  ) {
    return this.clinicService.getPractitionerConfig(user.id, clinicId);
  }

  @Put(':clinicId/practitioner-config')
  @RequireClinicRole('owner')
  upsertPractitionerConfig(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: UpsertPractitionerClinicDto,
  ) {
    return this.clinicService.upsertPractitionerConfig(user.id, clinicId, body);
  }

  @Post(':clinicId/leave')
  @RequireClinicRole('owner')
  addLeave(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreatePractitionerLeaveDto,
  ) {
    return this.clinicService.addLeave(user.id, body);
  }

  /** A doctor's upcoming one-off blocks here (default: the caller's own). */
  @Get(':clinicId/schedule-blocks')
  @RequireStaffPermission('manageSchedule')
  listScheduleBlocks(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Query('practitionerId', new ParseUUIDPipe({ optional: true }))
    practitionerId?: string,
  ) {
    return this.scheduleBlocks.list(clinicId, practitionerId ?? user.id);
  }

  @Post(':clinicId/schedule-blocks')
  @RequireStaffPermission('manageSchedule')
  createScheduleBlock(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: CreateScheduleBlockDto,
  ) {
    return this.scheduleBlocks.create(clinicId, user.id, body);
  }

  @Delete(':clinicId/schedule-blocks/:blockId')
  @RequireStaffPermission('manageSchedule')
  @HttpCode(204)
  async removeScheduleBlock(
    @Param('clinicId') clinicId: string,
    @Param('blockId', ParseUUIDPipe) blockId: string,
  ) {
    await this.scheduleBlocks.remove(clinicId, blockId);
  }

  @Post(':clinicId/staff')
  @RequireStaffPermission('manageTeam')
  async inviteStaff(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Param('clinicId') clinicId: string,
    @Body() body: InviteStaffDto,
  ) {
    const { row, previous } = await this.clinicService.inviteStaff(
      clinicId,
      user.id,
      body,
    );
    // Inviting someone already active here changes their access: log it as
    // a change, with what it was, so the owner can see what moved.
    if (previous?.status === 'active') {
      await this.recordAccessChange(
        request,
        clinicId,
        'update',
        'staff',
        row?.id,
        {
          fullName: body.fullName,
          from: {
            role: previous.role,
            revokedPermissions: previous.revokedPermissions,
          },
          to: { role: body.role, revokedPermissions: row?.revokedPermissions },
        },
      );
    } else {
      await this.recordAccessChange(
        request,
        clinicId,
        'create',
        'staff',
        row?.id,
        {
          fullName: body.fullName,
          role: body.role,
          revokedPermissions: row?.revokedPermissions,
        },
      );
    }
    return row;
  }

  @Get(':clinicId/staff')
  @RequireStaffPermission('manageTeam')
  listStaff(@Param('clinicId') clinicId: string) {
    return this.clinicService.listStaff(clinicId);
  }

  @Delete(':clinicId/staff/:staffId')
  @RequireStaffPermission('manageTeam')
  async revokeStaff(
    @Req() request: Request,
    @Param('clinicId') clinicId: string,
    @Param('staffId') staffId: string,
  ) {
    const member = await this.clinicService.revokeStaff(clinicId, staffId);
    await this.recordAccessChange(
      request,
      clinicId,
      'delete',
      'staff',
      staffId,
      {
        fullName: member.fullName,
        role: member.role,
      },
    );
  }

  /** For a staff member who lost their authenticator: they set it up again at next sign-in. */
  @Delete(':clinicId/staff/:staffId/second-step')
  @RequireStaffPermission('manageTeam')
  async resetSecondStep(
    @Req() request: Request,
    @Param('clinicId') clinicId: string,
    @Param('staffId') staffId: string,
  ) {
    const member = await this.clinicService.resetSecondStep(clinicId, staffId);
    await this.recordAccessChange(
      request,
      clinicId,
      'delete',
      'second_step',
      staffId,
      { fullName: member.fullName, role: member.role },
    );
  }

  /**
   * Non-clinical: name, phone, last visit only. See ClinicService.listPatients.
   * A search by condition, medicine or allergy says something about the
   * health of everyone it finds: it needs viewRecords, and it's on the audit
   * trail with its filters and how many it found (no record, no answer).
   */
  @Get(':clinicId/patients')
  @RequireStaffPermission('viewRecords', 'manageSchedule')
  async listPatients(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Param('clinicId') clinicId: string,
    @Query() query: PatientListQueryDto,
  ) {
    const rows = await this.clinicService.listPatients(
      clinicId,
      user.id,
      query,
    );
    if (hasClinicalCriteria(query)) {
      try {
        await this.recordPatientChange(
          request,
          clinicId,
          'view',
          'patient_search',
          undefined,
          undefined,
          { filters: query, rows: rows.length },
        );
      } catch (err) {
        throw new ServiceUnavailableException(
          {
            statusCode: 503,
            code: 'audit_view_refused',
            message:
              'This access could not be recorded, so it was refused. Please try again.',
          },
          { cause: err },
        );
      }
    }
    return rows;
  }

  /**
   * The list as CSV, same filters as on screen. "Export data" is the
   * owner's; the export is on the audit trail with its filters and size,
   * recorded before the file is sent (no record, no file).
   */
  @Get(':clinicId/patients/export')
  @RequireStaffPermission('exportData')
  async exportPatients(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Param('clinicId') clinicId: string,
    @Query() query: PatientListQueryDto,
  ) {
    const { csv, count } = await this.clinicService.exportPatients(
      clinicId,
      user.id,
      query,
    );
    await this.recordPatientChange(
      request,
      clinicId,
      'export',
      'patient_list',
      undefined,
      undefined,
      { filters: query, rows: count, format: 'csv' },
    );
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="patients-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    return csv;
  }

  /**
   * The front desk registering a patient (Add patient), or adding one of the
   * practice's other branches' patients here. They're on this branch's list
   * from now on, visit or not.
   */
  @Post(':clinicId/patients')
  @RequireStaffPermission('manageSchedule', 'editRecords')
  async addPatient(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Param('clinicId') clinicId: string,
    @Body() body: AddPatientDto,
  ) {
    const added = await this.clinicService.addPatient(clinicId, user.id, body);
    await this.recordPatientChange(
      request,
      clinicId,
      added.alreadyPatient ? 'update' : 'create',
      'patient',
      added.familyMemberId ?? added.patientId,
      added.patientId,
      {
        mrn: added.mrn,
        fullName: added.fullName,
        familyMemberId: added.familyMemberId,
        ...(added.alreadyPatient
          ? { addedToBranch: true }
          : { newHousehold: !body.household }),
      },
    );
    return added;
  }

  /** Stars a patient for the caller (the list's favourites). */
  @Put(':clinicId/patients/favorites')
  @RequireStaffPermission('viewRecords', 'manageSchedule')
  async addFavorite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: PatientSubjectDto,
  ) {
    await this.clinicService.setFavorite(clinicId, user.id, body, true);
  }

  @Delete(':clinicId/patients/favorites')
  @RequireStaffPermission('viewRecords', 'manageSchedule')
  @HttpCode(204)
  async removeFavorite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: PatientSubjectDto,
  ) {
    await this.clinicService.setFavorite(clinicId, user.id, body, false);
  }

  /** The practice's doctors, to choose a patient's primary doctor from. */
  @Get(':clinicId/primary-doctors')
  @RequireStaffPermission('editRecords')
  listPrimaryDoctors(@Param('clinicId') clinicId: string) {
    return this.clinicService.listPrimaryDoctors(clinicId);
  }

  /**
   * Possible duplicates at this practice: the same CNIC / B-Form, or the
   * same mobile and date of birth. Declared before ':patientId' so
   * "duplicates" isn't read as a patient id.
   */
  @Get(':clinicId/patients/duplicates')
  @RequireStaffPermission('viewRecords', 'manageSchedule')
  listDuplicates(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
  ) {
    return this.clinicService.listDuplicates(clinicId, user.id);
  }

  /**
   * Merges two records inside the practice: the clinic shows the kept one,
   * with both histories. The front desk (where duplicates start) and
   * clinical staff can; it can be undone.
   */
  @Post(':clinicId/patient-merges')
  @RequireStaffPermission('manageSchedule', 'editRecords')
  async mergePatients(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Param('clinicId') clinicId: string,
    @Body() body: MergePatientsDto,
  ) {
    const result = await this.clinicService.mergePatients(
      clinicId,
      user.id,
      body.kept,
      body.merged,
    );
    await this.recordPatientChange(
      request,
      clinicId,
      'create',
      'patient_merge',
      result.id,
      result.kept.patientId,
      {
        kept: {
          mrn: result.kept.mrn,
          fullName: result.kept.fullName,
          familyMemberId: result.kept.familyMemberId,
        },
        merged: {
          mrn: result.merged.mrn,
          fullName: result.merged.fullName,
          patientId: result.merged.patientId,
          familyMemberId: result.merged.familyMemberId,
        },
      },
    );
    return { id: result.id };
  }

  @Delete(':clinicId/patient-merges/:mergeId')
  @RequireStaffPermission('manageSchedule', 'editRecords')
  async undoPatientMerge(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Param('clinicId') clinicId: string,
    @Param('mergeId') mergeId: string,
  ) {
    const { kept, merged } = await this.clinicService.undoPatientMerge(
      clinicId,
      user.id,
      mergeId,
    );
    await this.recordPatientChange(
      request,
      clinicId,
      'delete',
      'patient_merge',
      mergeId,
      kept?.patientId,
      {
        kept: kept && { mrn: kept.mrn, fullName: kept.fullName },
        merged: merged && { mrn: merged.mrn, fullName: merged.fullName },
      },
    );
  }

  /** "These are different people": the pair isn't flagged again. */
  @Post(':clinicId/patient-duplicates/dismissals')
  @RequireStaffPermission('manageSchedule', 'editRecords')
  async dismissDuplicate(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Param('clinicId') clinicId: string,
    @Body() body: DismissDuplicateDto,
  ) {
    const { a, b } = await this.clinicService.dismissDuplicate(
      clinicId,
      user.id,
      body.a,
      body.b,
    );
    await this.recordPatientChange(
      request,
      clinicId,
      'create',
      'duplicate_dismissal',
      undefined,
      a.patientId,
      {
        a: { mrn: a.mrn, fullName: a.fullName },
        b: { mrn: b.mrn, fullName: b.fullName },
      },
    );
  }

  @Get(':clinicId/patients/:patientId')
  @RequireStaffPermission('viewRecords', 'manageSchedule')
  getPatientDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
  ) {
    return this.clinicService.getPatientDetail(clinicId, user.id, patientId);
  }

  @Get(':clinicId/patients/:patientId/family/:familyMemberId')
  @RequireStaffPermission('viewRecords', 'manageSchedule')
  getFamilyMemberDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('familyMemberId') familyMemberId: string,
  ) {
    return this.clinicService.getFamilyMemberDetail(
      clinicId,
      user.id,
      patientId,
      familyMemberId,
    );
  }

  /** Acuity, primary doctor and discharge: clinical judgement, so editRecords. */
  @Put(':clinicId/patients/:patientId/care')
  @RequireStaffPermission('editRecords')
  @Audit('update', 'patient_care')
  async updatePatientCare(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Body() body: UpdatePatientCareDto,
  ) {
    const { after } = await this.clinicService.updatePatientCare(
      clinicId,
      user.id,
      patientId,
      undefined,
      body,
    );
    return after;
  }

  @Put(':clinicId/patients/:patientId/family/:familyMemberId/care')
  @RequireStaffPermission('editRecords')
  @Audit('update', 'patient_care')
  async updateFamilyMemberCare(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('familyMemberId') familyMemberId: string,
    @Body() body: UpdatePatientCareDto,
  ) {
    const { after } = await this.clinicService.updatePatientCare(
      clinicId,
      user.id,
      patientId,
      familyMemberId,
      body,
    );
    return after;
  }

  /** CNIC / B-Form: the front desk takes it at registration, clinical staff can too. */
  @Put(':clinicId/patients/:patientId/identity')
  @RequireStaffPermission('manageSchedule', 'editRecords')
  @Audit('update', 'patient_identity')
  updatePatientIdentity(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Body() body: UpdatePatientIdentityDto,
  ) {
    return this.clinicService.updatePatientIdentity(
      clinicId,
      user.id,
      patientId,
      undefined,
      body,
    );
  }

  @Put(':clinicId/patients/:patientId/family/:familyMemberId/identity')
  @RequireStaffPermission('manageSchedule', 'editRecords')
  @Audit('update', 'patient_identity')
  updateFamilyMemberIdentity(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('familyMemberId') familyMemberId: string,
    @Body() body: UpdatePatientIdentityDto,
  ) {
    return this.clinicService.updatePatientIdentity(
      clinicId,
      user.id,
      patientId,
      familyMemberId,
      body,
    );
  }

  /** The side panel's latest vitals: clinical, so viewRecords, and audited. */
  @Get(':clinicId/patients/:patientId/vitals/latest')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'vitals')
  getLatestVitals(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
  ) {
    return this.clinicService.latestVitals(clinicId, user.id, patientId);
  }

  @Get(':clinicId/patients/:patientId/family/:familyMemberId/vitals/latest')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'vitals')
  getFamilyMemberLatestVitals(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('familyMemberId') familyMemberId: string,
  ) {
    return this.clinicService.latestVitals(
      clinicId,
      user.id,
      patientId,
      familyMemberId,
    );
  }

  /** Notes, prescriptions, readings and records, for the record page. */
  @Get(':clinicId/patients/:patientId/timeline')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'patient_timeline')
  getTimeline(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
  ) {
    return this.clinicService.getTimeline(clinicId, user.id, patientId);
  }

  @Get(':clinicId/patients/:patientId/family/:familyMemberId/timeline')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'patient_timeline')
  getFamilyMemberTimeline(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('familyMemberId') familyMemberId: string,
  ) {
    return this.clinicService.getTimeline(
      clinicId,
      user.id,
      patientId,
      familyMemberId,
    );
  }

  /** The practice's medicines for a patient, with adherence from their check-ins. */
  @Get(':clinicId/patients/:patientId/medications')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'medications')
  listMedications(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
  ) {
    return this.clinicService.listMedications(clinicId, user.id, patientId);
  }

  @Get(':clinicId/patients/:patientId/family/:familyMemberId/medications')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'medications')
  listFamilyMemberMedications(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('familyMemberId') familyMemberId: string,
  ) {
    return this.clinicService.listMedications(
      clinicId,
      user.id,
      patientId,
      familyMemberId,
    );
  }

  @Post(':clinicId/patients/:patientId/medications')
  @RequireStaffPermission('editRecords')
  @Audit('create', 'medication')
  addMedication(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Body() body: AddMedicationDto,
  ) {
    return this.clinicService.addMedication(
      clinicId,
      user.id,
      patientId,
      undefined,
      body,
    );
  }

  @Post(':clinicId/patients/:patientId/family/:familyMemberId/medications')
  @RequireStaffPermission('editRecords')
  @Audit('create', 'medication')
  addFamilyMemberMedication(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('familyMemberId') familyMemberId: string,
    @Body() body: AddMedicationDto,
  ) {
    return this.clinicService.addMedication(
      clinicId,
      user.id,
      patientId,
      familyMemberId,
      body,
    );
  }

  /** Whose medicines wait for a doctor, for the Today page: no medicine names. */
  @Get(':clinicId/medications/awaiting-confirmation')
  @RequireStaffPermission('signWithoutCosign')
  listMedicationsToConfirm(@Param('clinicId') clinicId: string) {
    return this.clinicService.listMedicationsToConfirm(clinicId);
  }

  /** A doctor confirms what a nurse or junior doctor added; then the patient sees it. */
  @Post(':clinicId/patients/:patientId/medications/:medicationId/confirm')
  @RequireStaffPermission('signWithoutCosign')
  @Audit('update', 'medication')
  confirmMedication(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('medicationId', ParseUUIDPipe) medicationId: string,
  ) {
    return this.clinicService.confirmMedication(
      clinicId,
      user.id,
      patientId,
      undefined,
      medicationId,
    );
  }

  @Post(
    ':clinicId/patients/:patientId/family/:familyMemberId/medications/:medicationId/confirm',
  )
  @RequireStaffPermission('signWithoutCosign')
  @Audit('update', 'medication')
  confirmFamilyMemberMedication(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('familyMemberId') familyMemberId: string,
    @Param('medicationId', ParseUUIDPipe) medicationId: string,
  ) {
    return this.clinicService.confirmMedication(
      clinicId,
      user.id,
      patientId,
      familyMemberId,
      medicationId,
    );
  }

  @Post(':clinicId/patients/:patientId/medications/:medicationId/stop')
  @RequireStaffPermission('editRecords')
  @Audit('update', 'medication')
  stopMedication(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('medicationId', ParseUUIDPipe) medicationId: string,
    @Body() body: StopMedicationDto,
  ) {
    return this.clinicService.stopMedication(
      clinicId,
      user.id,
      patientId,
      undefined,
      medicationId,
      body.reason,
    );
  }

  @Post(
    ':clinicId/patients/:patientId/family/:familyMemberId/medications/:medicationId/stop',
  )
  @RequireStaffPermission('editRecords')
  @Audit('update', 'medication')
  stopFamilyMemberMedication(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('familyMemberId') familyMemberId: string,
    @Param('medicationId', ParseUUIDPipe) medicationId: string,
    @Body() body: StopMedicationDto,
  ) {
    return this.clinicService.stopMedication(
      clinicId,
      user.id,
      patientId,
      familyMemberId,
      medicationId,
      body.reason,
    );
  }

  /** The patient's own target ranges for their readings. */
  @Put(':clinicId/patients/:patientId/vital-targets')
  @RequireStaffPermission('editRecords')
  @Audit('update', 'vital_targets')
  saveVitalTargets(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Body() body: VitalTargetsDto,
  ) {
    return this.clinicService.saveVitalTargets(
      clinicId,
      user.id,
      patientId,
      undefined,
      body,
    );
  }

  @Put(':clinicId/patients/:patientId/family/:familyMemberId/vital-targets')
  @RequireStaffPermission('editRecords')
  @Audit('update', 'vital_targets')
  saveFamilyMemberVitalTargets(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('familyMemberId') familyMemberId: string,
    @Body() body: VitalTargetsDto,
  ) {
    return this.clinicService.saveVitalTargets(
      clinicId,
      user.id,
      patientId,
      familyMemberId,
      body,
    );
  }

  /**
   * Vault records the patient linked to a visit here — prescriptions/lab
   * reports reveal medical info, so this excludes receptionist, same as
   * clinical notes. Owner and junior_doctor both get full clinical
   * visibility on this clinic's patients.
   */
  @Get(':clinicId/patients/:patientId/records')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'patient_record')
  getPatientRecords(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
  ) {
    return this.clinicService.getPatientRecords(clinicId, user.id, patientId);
  }

  @Get(':clinicId/patients/:patientId/family/:familyMemberId/records')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'patient_record')
  getFamilyMemberRecords(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('familyMemberId') familyMemberId: string,
  ) {
    return this.clinicService.getFamilyMemberRecords(
      clinicId,
      user.id,
      patientId,
      familyMemberId,
    );
  }

  @Get(':clinicId/records/:recordId/signed-url')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'patient_record')
  getRecordSignedUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('recordId') recordId: string,
  ) {
    return this.clinicService.getRecordSignedUrl(clinicId, user.id, recordId);
  }

  @Get(':clinicId/patients/:patientId/medical-summary')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'medical_summary')
  getPatientMedicalSummary(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
  ) {
    return this.clinicService.getPatientMedicalSummary(
      clinicId,
      user.id,
      patientId,
    );
  }

  @Put(':clinicId/patients/:patientId/medical-summary')
  @RequireStaffPermission('editRecords')
  @Audit('update', 'medical_summary')
  upsertPatientMedicalSummary(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Body() body: UpsertMedicalSummaryDto,
  ) {
    return this.clinicService.upsertPatientMedicalSummary(
      clinicId,
      patientId,
      user.id,
      body,
    );
  }

  @Get(':clinicId/patients/:patientId/family/:familyMemberId/medical-summary')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'medical_summary')
  getFamilyMemberMedicalSummary(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('familyMemberId') familyMemberId: string,
  ) {
    return this.clinicService.getFamilyMemberMedicalSummary(
      clinicId,
      user.id,
      patientId,
      familyMemberId,
    );
  }

  @Put(':clinicId/patients/:patientId/family/:familyMemberId/medical-summary')
  @RequireStaffPermission('editRecords')
  @Audit('update', 'medical_summary')
  upsertFamilyMemberMedicalSummary(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId') patientId: string,
    @Param('familyMemberId') familyMemberId: string,
    @Body() body: UpsertMedicalSummaryDto,
  ) {
    return this.clinicService.upsertFamilyMemberMedicalSummary(
      clinicId,
      patientId,
      familyMemberId,
      user.id,
      body,
    );
  }

  /**
   * Owner-only, deliberately not a permission — visit counts and
   * estimated revenue are practice-level business data that no staff
   * permission grants.
   */
  @Get(':clinicId/analytics')
  @RequireClinicRole('owner')
  getAnalytics(@Param('clinicId') clinicId: string) {
    return this.clinicService.getAnalytics(clinicId);
  }

  /** Default landing screen for the clinic dashboard. */
  @Get(':clinicId/today')
  @RequireStaffPermission('manageSchedule')
  listToday(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
  ) {
    return this.clinicService.listToday(clinicId, user.id);
  }

  /** The front desk's Appointments: one day (today or tomorrow there), every status. */
  @Get(':clinicId/appointments')
  @RequireStaffPermission('manageSchedule')
  listDeskDay(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Query() query: ScheduleDayQueryDto,
  ) {
    return this.clinicService.listDeskDay(clinicId, user.id, query.date);
  }

  @Get(':clinicId/waitlist')
  @RequireStaffPermission('manageSchedule')
  listWaitlist(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
  ) {
    return this.clinicService.listClinicWaitlist(clinicId, user.id);
  }

  @Post(':clinicId/check-in')
  @RequireStaffPermission('manageSchedule')
  checkIn(
    @Param('clinicId') clinicId: string,
    @Body() body: CheckInAppointmentDto,
  ) {
    return this.clinicService.checkIn(clinicId, body);
  }

  /** The check-in wizard's "Send by email": the token slip to the patient. */
  @Post(':clinicId/appointments/:appointmentId/token-email')
  @RequireStaffPermission('manageSchedule')
  emailVisitToken(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.clinicService.emailVisitToken(clinicId, user.id, appointmentId);
  }

  /** The queue board: a checked-in patient's next stage, or done. */
  @Post(':clinicId/appointments/:appointmentId/stage')
  @RequireStaffPermission('manageSchedule')
  moveVisitStage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Body() body: MoveVisitStageDto,
  ) {
    return this.clinicService.moveVisitStage(
      clinicId,
      user.id,
      appointmentId,
      body,
    );
  }

  /** The key for the branch's waiting-room TV link. */
  @Get(':clinicId/tv-link')
  @RequireStaffPermission('manageSchedule')
  tvLink(@Param('clinicId') clinicId: string) {
    return this.waitingRoom.link(clinicId);
  }

  /** A new TV link; the old one stops working. */
  @Post(':clinicId/tv-link')
  @RequireStaffPermission('manageSchedule')
  replaceTvLink(@Param('clinicId') clinicId: string) {
    return this.waitingRoom.replaceLink(clinicId);
  }

  /** Today's doctors at the branch: where each is now, and who they still have to see. */
  @Get(':clinicId/doctors/status')
  @RequireStaffPermission('manageSchedule')
  listDoctorStatus(@Param('clinicId') clinicId: string) {
    return this.doctorStatus.list(clinicId);
  }

  /** Available, in consult, prayer break, or running late (by how much). */
  @Post(':clinicId/doctors/:practitionerId/status')
  @RequireStaffPermission('manageSchedule')
  setDoctorStatus(
    @Param('clinicId') clinicId: string,
    @Param('practitionerId', ParseUUIDPipe) practitionerId: string,
    @Body() body: SetDoctorStatusDto,
  ) {
    return this.doctorStatus.setStatus(clinicId, practitionerId, body);
  }

  /** Emails the doctor's patients still to be seen today that they'll start late. */
  @Post(':clinicId/doctors/:practitionerId/notify-delay')
  @RequireStaffPermission('messagePatients')
  notifyDelay(
    @Param('clinicId') clinicId: string,
    @Param('practitionerId', ParseUUIDPipe) practitionerId: string,
    @Body() body: NotifyDelayDto,
  ) {
    return this.doctorStatus.notifyDelay(clinicId, practitionerId, body);
  }

  /**
   * "A junior doctor sees the patients assigned to them, not the whole
   * practice" — owner-only, same trust level as staff invite/revoke above.
   */
  @Get(':clinicId/patient-assignments')
  @RequireStaffPermission('manageTeam')
  listPatientAssignments(@Param('clinicId') clinicId: string) {
    return this.clinicService.listPatientAssignments(clinicId);
  }

  @Post(':clinicId/patient-assignments')
  @RequireStaffPermission('manageTeam')
  async assignPatient(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request,
    @Param('clinicId') clinicId: string,
    @Body() body: AssignPatientDto,
  ) {
    const row = await this.clinicService.assignPatient(
      clinicId,
      user.id,
      body.juniorDoctorUserId,
      body.patientId,
      body.familyMemberId,
    );
    await this.recordAccessChange(
      request,
      clinicId,
      'create',
      'patient_assignment',
      row?.id,
      {
        juniorDoctorUserId: body.juniorDoctorUserId,
        patientId: body.patientId,
        familyMemberId: body.familyMemberId ?? null,
      },
      body.patientId,
    );
    return row;
  }

  @Delete(':clinicId/patient-assignments/:assignmentId')
  @RequireStaffPermission('manageTeam')
  async unassignPatient(
    @Req() request: Request,
    @Param('clinicId') clinicId: string,
    @Param('assignmentId') assignmentId: string,
  ) {
    const removed = await this.clinicService.unassignPatient(
      clinicId,
      assignmentId,
    );
    await this.recordAccessChange(
      request,
      clinicId,
      'delete',
      'patient_assignment',
      assignmentId,
      {
        juniorDoctorUserId: removed.juniorDoctorUserId,
        patientId: removed.patientId,
        familyMemberId: removed.familyMemberId,
      },
      removed.patientId,
    );
  }

  /**
   * "Not part of your role: prescription pad" — owner/junior_doctor only,
   * same way receptionist is excluded from clinical-notes routes. A
   * junior_doctor caller is further scoped to their assigned patients by
   * ClinicService.recordVitals.
   */
  @Put(':clinicId/appointments/:appointmentId/vitals')
  @RequireStaffPermission('editRecords')
  @Audit('update', 'vitals')
  recordVitals(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
    @Body() body: RecordVitalsDto,
  ) {
    return this.clinicService.recordVitals(
      clinicId,
      appointmentId,
      user.id,
      body,
    );
  }

  /**
   * Open high-acuity alerts at this branch: vitals out of range, or one of
   * the practice's rules met. Clinical staff only, like recording them.
   */
  @Get(':clinicId/vital-alerts')
  @RequireStaffPermission('editRecords')
  @Audit('view', 'vital_alerts')
  listVitalAlerts(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
  ) {
    return this.clinicService.listVitalAlerts(clinicId, user.id);
  }

  /** Those acknowledged in the last 30 days. */
  @Get(':clinicId/vital-alerts/acknowledged')
  @RequireStaffPermission('editRecords')
  @Audit('view', 'vital_alerts')
  listAcknowledgedAlerts(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
  ) {
    return this.clinicService.listAcknowledgedAlerts(clinicId, user.id);
  }

  @Post(':clinicId/vital-alerts/:alertId/acknowledge')
  @RequireStaffPermission('editRecords')
  @Audit('update', 'vital_alert')
  acknowledgeVitalAlert(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('alertId', ParseUUIDPipe) alertId: string,
    @Body() body: AcknowledgeAlertDto,
  ) {
    return this.clinicService.acknowledgeVitalAlert(
      clinicId,
      user.id,
      alertId,
      body.note,
    );
  }

  @Get(':clinicId/appointments/:appointmentId/vitals')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'vitals')
  getVitals(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
  ) {
    return this.clinicService.getVitals(clinicId, user.id, appointmentId);
  }

  /**
   * The picker for attachRecord below — recent visits, not a patient
   * search box, so staff match a report to "the pending order."
   */
  @Get(':clinicId/appointments/recent')
  @RequireStaffPermission('editRecords')
  listAppointmentsForAttach(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
  ) {
    return this.clinicService.listAppointmentsForAttach(clinicId, user.id);
  }

  /**
   * "A lab report came in" (journeys.html) — appointmentId is the match,
   * there's no patient-name field to misattach against a same-named
   * patient.
   */
  @Post(':clinicId/records')
  @RequireStaffPermission('editRecords')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }),
  )
  @Audit('create', 'patient_record')
  attachRecord(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: AttachVaultRecordDto,
    @UploadedFile() file: ClinicUploadedFile,
  ) {
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }
    return this.clinicService.attachRecord(
      clinicId,
      user.id,
      body.appointmentId,
      body.recordType,
      file,
    );
  }
}
