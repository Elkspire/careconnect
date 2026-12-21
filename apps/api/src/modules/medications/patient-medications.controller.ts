import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { MedicationDoseDto, MedicationSupplyDto } from './medications.dto';
import { MedicationsService } from './medications.service';

/**
 * The patient's side of their medicines: today's doses for them and their
 * family, checked off at home. Adherence on the clinic's Medications tab
 * comes from these.
 */
@Controller('patients/me/medications')
export class PatientMedicationsController {
  constructor(private readonly medications: MedicationsService) {}

  @Get('today')
  today(@CurrentUser() user: AuthenticatedUser) {
    return this.medications.todayFor(user.id);
  }

  @Post(':medicationId/doses')
  @HttpCode(204)
  take(
    @CurrentUser() user: AuthenticatedUser,
    @Param('medicationId', ParseUUIDPipe) medicationId: string,
    @Body() body: MedicationDoseDto,
  ) {
    return this.medications.takeDose(user.id, user.id, medicationId, body);
  }

  @Delete(':medicationId/doses/:slot')
  @HttpCode(204)
  untake(
    @CurrentUser() user: AuthenticatedUser,
    @Param('medicationId', ParseUUIDPipe) medicationId: string,
    @Param('slot', ParseIntPipe) slot: number,
  ) {
    return this.medications.untakeDose(user.id, medicationId, slot);
  }

  /** How much they have now: after counting, or a refill. */
  @Put(':medicationId/supply')
  @HttpCode(204)
  setSupply(
    @CurrentUser() user: AuthenticatedUser,
    @Param('medicationId', ParseUUIDPipe) medicationId: string,
    @Body() body: MedicationSupplyDto,
  ) {
    return this.medications.setSupply(user.id, user.id, medicationId, body);
  }

  @Delete(':medicationId/supply')
  @HttpCode(204)
  clearSupply(
    @CurrentUser() user: AuthenticatedUser,
    @Param('medicationId', ParseUUIDPipe) medicationId: string,
  ) {
    return this.medications.clearSupply(user.id, medicationId);
  }
}
