import {
  chatAfterSchema,
  chatBeforeSchema,
  chatInboxQuerySchema,
  chatMessageSchema,
  chatReadSchema,
  startChatSchema,
} from '@careconnect/validation';
import { createZodDto } from 'nestjs-zod';

export class StartChatDto extends createZodDto(startChatSchema) {}
export class ChatMessageDto extends createZodDto(chatMessageSchema) {}
export class ChatAfterDto extends createZodDto(chatAfterSchema) {}
export class ChatBeforeDto extends createZodDto(chatBeforeSchema) {}
export class ChatReadDto extends createZodDto(chatReadSchema) {}
export class ChatInboxQueryDto extends createZodDto(chatInboxQuerySchema) {}
