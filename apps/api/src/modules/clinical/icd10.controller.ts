import { Controller, Get, Query } from '@nestjs/common';
import { RequireStaffPermission } from '../../common/decorators/require-clinic-role.decorator';
import { searchIcd10 } from './icd10';

/** Diagnosis codes to pick from while writing a note: a public list, nothing about a patient. */
@Controller('clinics/:clinicId/icd10')
export class Icd10Controller {
  /** `q` is part of a code or a name; without one, the everyday diagnoses. */
  @Get()
  @RequireStaffPermission('editRecords')
  search(@Query('q') q?: string | string[]) {
    return searchIcd10(typeof q === 'string' ? q.slice(0, 100) : '');
  }
}
