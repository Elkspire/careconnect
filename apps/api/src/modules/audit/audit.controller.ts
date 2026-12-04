import { Controller, Get, Param, Query } from '@nestjs/common';
import { auditTrailQuerySchema } from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireClinicRole } from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { AuditLogService } from './audit.service';

class AuditTrailQueryDto extends createZodDto(auditTrailQuerySchema) {}

@Controller()
export class AuditController {
  constructor(private readonly auditLogService: AuditLogService) {}

  /** A courtesy/debug view of the caller's own actions — mirrors the audit_log_select_own RLS policy. */
  @Get('audit-log/mine')
  listMine(@CurrentUser() user: AuthenticatedUser) {
    return this.auditLogService.listForActor(user.id);
  }

  /**
   * The owner's audit trail (Team & access → Audit trail): everything
   * recorded at this branch, filtered by kind, person and dates.
   */
  @Get('clinics/:clinicId/audit-log')
  @RequireClinicRole('owner')
  listForBranch(
    @Param('clinicId') clinicId: string,
    @Query() query: AuditTrailQueryDto,
  ) {
    return this.auditLogService.listForBranch(clinicId, query);
  }
}
