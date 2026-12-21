import {
  Body,
  Controller,
  Get,
  HttpCode,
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
  CosignPrescriptionDto,
  CreateClinicalNoteDto,
  ReturnPrescriptionDto,
  SavePrescriptionDto,
  SignClinicalNoteDto,
  UpdateClinicalNoteDto,
} from './clinical.dto';
import { ClinicalService } from './clinical.service';
import { CosignQueueService } from './cosign-queue.service';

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
  constructor(
    private readonly clinicalService: ClinicalService,
    private readonly cosignQueue: CosignQueueService,
  ) {}

  @Post()
  @RequireStaffPermission('editRecords')
  @Audit('create', 'clinical_note', undefined, ['revision'])
  createNote(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: CreateClinicalNoteDto,
  ) {
    return this.clinicalService.createNote(user.id, clinicId, body);
  }

  /**
   * Who is waiting for the owner's co-sign, for the Today page. Declared
   * before ':appointmentId' so the router doesn't read "awaiting-cosign" as an appointment id.
   */
  @Get('awaiting-cosign')
  @RequireClinicRole('owner')
  listAwaitingCosign(@Param('clinicId') clinicId: string) {
    return this.clinicalService.listAwaitingCosign(clinicId);
  }

  /**
   * The co-sign queue in full, to decide from: everyone's for the owner,
   * and their own for whoever wrote them.
   */
  @Get('cosign-queue')
  @RequireStaffPermission('writePrescriptions')
  @Audit('view', 'cosign_queue')
  listCosignQueue(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
  ) {
    return this.cosignQueue.list(user.id, clinicId);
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

  /** Drafts save themselves as they're typed: one audit entry per person every 10 minutes. */
  @Patch(':appointmentId')
  @RequireStaffPermission('editRecords')
  @Audit('update', 'clinical_note', undefined, ['revision'], 10)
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

  /** Doctors only (the service checks): the note can't change after this, and the patient sees it. */
  @Post(':appointmentId/sign')
  @HttpCode(200)
  @RequireStaffPermission('editRecords')
  @Audit('update', 'clinical_note_signature')
  signNote(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
    @Body() body: SignClinicalNoteDto,
  ) {
    return this.clinicalService.signNote(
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

  /** The patient's own answers, sent before the visit. */
  @Get(':appointmentId/pre-visit-form')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'pre_visit_form')
  getPreVisitForm(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
  ) {
    return this.clinicalService.getPreVisitForm(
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

  /** What the patient is already taking, so a repeat shows while it's being typed. */
  @Get(':appointmentId/current-medicines')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'clinical_note')
  listCurrentMedicines(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
  ) {
    return this.clinicalService.listCurrentMedicines(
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
    @Body() body: CosignPrescriptionDto,
  ) {
    return this.cosignQueue.cosign(
      user.id,
      clinicId,
      appointmentId,
      body.itemIds,
    );
  }

  /** Back to whoever wrote it, with a reason. The patient still doesn't see it. */
  @Post(':appointmentId/prescription/return')
  @RequireClinicRole('owner')
  @Audit('update', 'prescription_return')
  returnPrescription(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('appointmentId') appointmentId: string,
    @Body() body: ReturnPrescriptionDto,
  ) {
    return this.cosignQueue.sendBack(user.id, clinicId, appointmentId, body);
  }
}
