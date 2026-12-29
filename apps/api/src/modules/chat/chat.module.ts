import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { chatCryptoFactory } from './chat-crypto';
import { ChatController, ClinicChatController } from './chat.controller';
import { ChatService } from './chat.service';

@Module({
  imports: [AuditModule, NotificationsModule],
  controllers: [ChatController, ClinicChatController],
  providers: [ChatService, chatCryptoFactory],
})
export class ChatModule {}
