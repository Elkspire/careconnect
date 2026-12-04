import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import { Audit } from '../../common/decorators/audit.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import {
  RequireClinicRole,
  RequireStaffPermission,
} from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { AuditLogInterceptor } from '../../common/interceptors/audit-log.interceptor';
import {
  CreateClinicalNoteDto,
  SavePrescriptionDto,
  UpdateClinicalNoteDto,
} from './clinical.dto';
import { ClinicalService } from './clinical.service';

/**
 * Reading needs viewRecords, writing a note editRecords, and prescribing
 * writePrescriptions (see ROLE_PERMISSION_CEILING), checked by
 * ClinicRoleGuard; ClinicalService then checks the caller treats this
 * patient at this clinic. The RLS policy on clinical_notes still only
 * trusts `practitioner_id = auth.uid()`, since RLS doesn't run for
 * API-mediated traffic anyway — this API-side check is the real
 * enforcement.
 */
@Controller('clinics/:clinicId/clinical-notes')
@UseInterceptors(AuditLogInterceptor)
export class ClinicalController {
  constructor(private readonly clinicalService: ClinicalService) {}

  @Post()
  @RequireStaffPermission('editRecords')
  @Audit('create', 'clinical_note')
  createNote(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: CreateClinicalNoteDto,
  ) {
    return this.clinicalService.createNote(user.id, clinicId, body);
  }

  /**
   * The owner's co-sign queue. Declared before ':appointmentId' so the
   * router doesn't read "awaiting-cosign" as an appointment id.
   */
  @Get('awaiting-cosign')
  @RequireClinicRole('owner')
  listAwaitingCosign(@Param('clinicId') clinicId: string) {
    return this.clinicalService.listAwaitingCosign(clinicId);
  }

  @Get(':appointmentId')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'clinical_note')
  getNote(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
  ) {
    return this.clinicalService.getNote(user.id, clinicId, appointmentId);
  }

  @Patch(':appointmentId')
  @RequireStaffPermission('editRecords')
  @Audit('update', 'clinical_note')
  updateNote(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
    @Body() body: UpdateClinicalNoteDto,
  ) {
    return this.clinicalService.updateNote(
      user.id,
      clinicId,
      appointmentId,
      body,
    );
  }

  @Get(':appointmentId/allergies')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'clinical_note')
  getAppointmentAllergies(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
  ) {
    return this.clinicalService.getAppointmentAllergies(
      user.id,
      clinicId,
      appointmentId,
    );
  }

  @Get(':appointmentId/prescription')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'clinical_note')
  getPrescription(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
  ) {
    return this.clinicalService.getPrescription(
      user.id,
      clinicId,
      appointmentId,
    );
  }

  @Post(':appointmentId/prescription')
  @RequireStaffPermission('writePrescriptions')
  @Audit('update', 'prescription', undefined, ['allergyWarnings'])
  savePrescription(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
    @Body() body: SavePrescriptionDto,
  ) {
    return this.clinicalService.savePrescription(
      user.id,
      clinicId,
      appointmentId,
      body,
    );
  }

  /** Only the owner co-signs ("Junior doctors can prescribe only with your co-sign"). */
  @Post(':appointmentId/prescription/cosign')
  @RequireClinicRole('owner')
  @Audit('update', 'prescription_cosign')
  cosignPrescription(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
  ) {
    return this.clinicalService.cosignPrescription(
      user.id,
      clinicId,
      appointmentId,
    );
  }
}
