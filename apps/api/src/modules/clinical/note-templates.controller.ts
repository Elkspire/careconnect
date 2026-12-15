import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireStaffPermission } from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { NoteTemplateDto } from './clinical.dto';
import { NoteTemplatesService } from './note-templates.service';

/**
 * Ready-made visit notes, shared by everyone in the practice who writes
 * them. Not about any patient, so not in the audit log.
 */
@Controller('clinics/:clinicId/note-templates')
export class NoteTemplatesController {
  constructor(private readonly templates: NoteTemplatesService) {}

  @Get()
  @RequireStaffPermission('editRecords')
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
  ) {
    return this.templates.list(user.id, clinicId);
  }

  @Post()
  @RequireStaffPermission('editRecords')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: NoteTemplateDto,
  ) {
    return this.templates.create(user.id, clinicId, body);
  }

  @Put(':templateId')
  @RequireStaffPermission('editRecords')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('templateId', ParseUUIDPipe) templateId: string,
    @Body() body: NoteTemplateDto,
  ) {
    return this.templates.update(user.id, clinicId, templateId, body);
  }

  @Delete(':templateId')
  @HttpCode(204)
  @RequireStaffPermission('editRecords')
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('templateId', ParseUUIDPipe) templateId: string,
  ) {
    return this.templates.remove(user.id, clinicId, templateId);
  }
}
