import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseInterceptors,
} from '@nestjs/common';
import { Audit } from '../../common/decorators/audit.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireClinicRole } from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { AuditLogInterceptor } from '../../common/interceptors/audit-log.interceptor';
import { AlertRulesService } from './alert-rules.service';
import { AlertDefaultsDto, SaveAlertRuleDto } from './clinic.dto';

/** What raises an alert at the owner's practice. Changes are on the audit trail. */
@Controller('clinics/:clinicId/alert-rules')
@UseInterceptors(AuditLogInterceptor)
export class AlertRulesController {
  constructor(private readonly alertRules: AlertRulesService) {}

  @Get()
  @RequireClinicRole('owner')
  list(@Param('clinicId') clinicId: string) {
    return this.alertRules.list(clinicId);
  }

  @Post()
  @RequireClinicRole('owner')
  @Audit('create', 'alert_rule')
  add(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: SaveAlertRuleDto,
  ) {
    return this.alertRules.add(clinicId, user.id, body);
  }

  /** The built-in alert. Declared before ':ruleId'. */
  @Put('defaults')
  @RequireClinicRole('owner')
  @Audit('update', 'alert_rule')
  setDefaults(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: AlertDefaultsDto,
  ) {
    return this.alertRules.setOutsideRange(
      clinicId,
      user.id,
      body.outsideRange,
    );
  }

  @Put(':ruleId')
  @RequireClinicRole('owner')
  @Audit('update', 'alert_rule')
  update(
    @Param('clinicId') clinicId: string,
    @Param('ruleId', ParseUUIDPipe) ruleId: string,
    @Body() body: SaveAlertRuleDto,
  ) {
    return this.alertRules.update(clinicId, ruleId, body);
  }

  @Delete(':ruleId')
  @RequireClinicRole('owner')
  @Audit('delete', 'alert_rule')
  remove(
    @Param('clinicId') clinicId: string,
    @Param('ruleId', ParseUUIDPipe) ruleId: string,
  ) {
    return this.alertRules.remove(clinicId, ruleId);
  }
}
