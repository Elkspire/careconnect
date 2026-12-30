import { Module } from '@nestjs/common';
import { ClinicModule } from '../clinic/clinic.module';
import { ClinicalModule } from '../clinical/clinical.module';
import { chatCryptoFactory } from '../chat/chat-crypto';
import { soapDrafterFactory } from './soap-drafter';
import {
  AiNotesSettingsController,
  SoapDraftsController,
} from './soap-drafts.controller';
import { SoapDraftsService } from './soap-drafts.service';

@Module({
  imports: [ClinicModule, ClinicalModule],
  controllers: [SoapDraftsController, AiNotesSettingsController],
  providers: [
    SoapDraftsService,
    // Drafts are sealed with the transcript's keys (CHAT_ENCRYPTION_KEYS).
    chatCryptoFactory,
    soapDrafterFactory,
  ],
})
export class SoapDraftsModule {}
