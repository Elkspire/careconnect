import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { CHAT_FILE_MAX_BYTES } from '@careconnect/shared-types';
import { Audit } from '../../common/decorators/audit.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequireStaffPermission } from '../../common/decorators/require-clinic-role.decorator';
import type { AuthenticatedUser } from '../../common/guards/supabase-auth.guard';
import { AuditLogInterceptor } from '../../common/interceptors/audit-log.interceptor';
import { requestOrigin } from '../../common/util/request-origin';
import { AuditLogService } from '../audit/audit.service';
import {
  ChatAfterDto,
  ChatBeforeDto,
  ChatInboxQueryDto,
  ChatMessageDto,
  ChatReadDto,
  StartChatDto,
} from './chat.dto';
import { ChatService, type ChatUpload } from './chat.service';

/** One file per message, read into memory to be checked and encrypted. */
const oneFile = FileInterceptor('file', {
  limits: { fileSize: CHAT_FILE_MAX_BYTES, files: 1 },
});

/** The decrypted file, shown in the browser rather than saved: a PDF or a photo. */
function asFile(file: { name: string; mime: string; data: Buffer }) {
  const ascii = file.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return new StreamableFile(file.data, {
    type: file.mime,
    length: file.data.length,
    disposition: `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
  });
}

/**
 * Secure chat, the patient's side (signed in): their conversations with
 * clinics, about themselves or a family member on their account.
 */
@Controller('chats')
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.chat.listMine(user.id);
  }

  @Get('unread')
  unread(@CurrentUser() user: AuthenticatedUser) {
    return this.chat.unreadMine(user.id);
  }

  /** Who they can write about, and the clinics and doctors they've seen. */
  @Get('contacts')
  contacts(@CurrentUser() user: AuthenticatedUser) {
    return this.chat.contacts(user.id);
  }

  @Post()
  start(@CurrentUser() user: AuthenticatedUser, @Body() body: StartChatDto) {
    return this.chat.start(user.id, body);
  }

  @Get(':id')
  thread(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ChatBeforeDto,
  ) {
    return this.chat.threadForPatient(user.id, id, query.before);
  }

  @Get(':id/messages')
  since(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ChatAfterDto,
  ) {
    return this.chat.newForPatient(user.id, id, query.after);
  }

  @Post(':id/messages')
  @UseInterceptors(oneFile)
  send(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ChatMessageDto,
    @UploadedFile() file?: ChatUpload,
  ) {
    return this.chat.sendAsPatient(user.id, id, body.body, file);
  }

  @Post(':id/read')
  @HttpCode(200)
  read(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ChatReadDto,
  ) {
    return this.chat.readAsPatient(user.id, id, body.upTo);
  }

  @Get(':id/messages/:messageId/file')
  async file(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseIntPipe) messageId: number,
  ) {
    return asFile(await this.chat.fileForPatient(user.id, id, messageId));
  }
}

/**
 * The clinic's inbox, for staff with "message patients". Opening a
 * conversation, writing in it, deciding on it and opening its files are on
 * the audit trail; fetching what's new in a conversation already open isn't
 * (the opening was), or each message would add an entry.
 */
@Controller('clinics/:clinicId/chats')
@UseInterceptors(AuditLogInterceptor)
export class ClinicChatController {
  constructor(
    private readonly chat: ChatService,
    private readonly audit: AuditLogService,
  ) {}

  @Get()
  @RequireStaffPermission('messagePatients')
  inbox(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Query() query: ChatInboxQueryDto,
  ) {
    return this.chat.inbox(clinicId, user.id, query);
  }

  @Get('unread')
  @RequireStaffPermission('messagePatients')
  unread(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
  ) {
    return this.chat.unreadClinic(clinicId, user.id);
  }

  @Get(':id')
  @RequireStaffPermission('messagePatients')
  @Audit('view', 'chat')
  thread(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ChatBeforeDto,
  ) {
    return this.chat.threadForClinic(clinicId, user.id, id, query.before);
  }

  @Get(':id/messages')
  @RequireStaffPermission('messagePatients')
  since(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ChatAfterDto,
  ) {
    return this.chat.newForClinic(clinicId, user.id, id, query.after);
  }

  @Post(':id/messages')
  @RequireStaffPermission('messagePatients')
  @Audit('create', 'chat_message')
  @UseInterceptors(oneFile)
  send(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ChatMessageDto,
    @UploadedFile() file?: ChatUpload,
  ) {
    return this.chat.sendAsStaff(clinicId, user.id, id, body.body, file);
  }

  @Post(':id/accept')
  @HttpCode(200)
  @RequireStaffPermission('messagePatients')
  @Audit('update', 'chat')
  accept(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.chat.decide(clinicId, user.id, id, 'accepted');
  }

  @Post(':id/decline')
  @HttpCode(200)
  @RequireStaffPermission('messagePatients')
  @Audit('update', 'chat')
  decline(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.chat.decide(clinicId, user.id, id, 'declined');
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequireStaffPermission('messagePatients')
  @Audit('update', 'chat')
  close(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.chat.decide(clinicId, user.id, id, 'closed');
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequireStaffPermission('messagePatients')
  @Audit('update', 'chat')
  reopen(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.chat.decide(clinicId, user.id, id, 'reopened');
  }

  @Post(':id/read')
  @HttpCode(200)
  @RequireStaffPermission('messagePatients')
  read(
    @CurrentUser() user: AuthenticatedUser,
    @Param('clinicId') clinicId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ChatReadDto,
  ) {
    return this.chat.readAsStaff(clinicId, user.id, id, body.upTo);
  }

  /** Recorded before the file is sent: no entry, no file. */
  @Get(':id/messages/:messageId/file')
  @RequireStaffPermission('messagePatients')
  async file(
    @CurrentUser() user: AuthenticatedUser,
    @Req() request: Request & { clinicRole?: string },
    @Param('clinicId') clinicId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseIntPipe) messageId: number,
  ) {
    const file = await this.chat.fileForClinic(
      clinicId,
      user.id,
      id,
      messageId,
    );
    await this.audit.record({
      ...requestOrigin(request),
      actorUserId: user.id,
      actorRole: request.clinicRole ?? 'unknown',
      action: 'view',
      resourceType: 'chat_attachment',
      resourceId: id,
      clinicId,
      patientId: file.patientId,
      metadata: {
        messageId,
        ...(file.familyMemberId && { familyMemberId: file.familyMemberId }),
      },
    });
    return asFile(file);
  }
}
