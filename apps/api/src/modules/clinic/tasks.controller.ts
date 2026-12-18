import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { Audit } from '../../common/decorators/audit.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireStaffPermission } from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { AuditLogInterceptor } from '../../common/interceptors/audit-log.interceptor';
import {
  CreateTaskDto,
  ListTasksDto,
  TaskDoneDto,
  UpdateTaskDto,
} from './clinic.dto';
import { TasksService } from './tasks.service';

/** Every role holds at least one of these: anyone on the team can have a task. */
const AnyStaff = () =>
  RequireStaffPermission('viewRecords', 'manageSchedule', 'billingPayments');

/** Tasks between a branch's staff. They name patients, so they're on the audit trail. */
@Controller('clinics/:clinicId')
@UseInterceptors(AuditLogInterceptor)
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Get('tasks')
  @AnyStaff()
  @Audit('view', 'tasks')
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Query() query: ListTasksDto,
  ) {
    return this.tasks.list(clinicId, user.id, query.scope);
  }

  /** The branch's active staff: names and roles only. */
  @Get('tasks/assignees')
  @AnyStaff()
  assignees(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
  ) {
    return this.tasks.assignees(clinicId, user.id);
  }

  @Post('tasks')
  @AnyStaff()
  @Audit('create', 'task')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Body() body: CreateTaskDto,
  ) {
    return this.tasks.create(clinicId, user.id, body);
  }

  @Put('tasks/:taskId')
  @AnyStaff()
  @Audit('update', 'task')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() body: UpdateTaskDto,
  ) {
    return this.tasks.update(clinicId, user.id, taskId, body);
  }

  @Post('tasks/:taskId/done')
  @AnyStaff()
  @Audit('update', 'task_done')
  setDone(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() body: TaskDoneDto,
  ) {
    return this.tasks.setDone(clinicId, user.id, taskId, body.done);
  }

  @Delete('tasks/:taskId')
  @AnyStaff()
  @Audit('delete', 'task')
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
  ) {
    return this.tasks.remove(clinicId, user.id, taskId);
  }

  @Get('patients/:patientId/tasks')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'tasks')
  listForPatient(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId', ParseUUIDPipe) patientId: string,
  ) {
    return this.tasks.listForPatient(clinicId, user.id, {
      patientId,
      familyMemberId: null,
    });
  }

  @Get('patients/:patientId/family/:familyMemberId/tasks')
  @RequireStaffPermission('viewRecords')
  @Audit('view', 'tasks')
  listForFamilyMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('patientId', ParseUUIDPipe) patientId: string,
    @Param('familyMemberId', ParseUUIDPipe) familyMemberId: string,
  ) {
    return this.tasks.listForPatient(clinicId, user.id, {
      patientId,
      familyMemberId,
    });
  }
}
