import type { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { TranscriptLanguage } from '@careconnect/shared-types';

/**
 * Turns transcript lines into the other language (Urdu ⇄ English). None is
 * set up yet: the browsers' own translators don't do Urdu, and a paid
 * service needs a decision. A provider is one class here and one setting
 * (TRANSCRIPT_TRANSLATION); until then lines are kept as spoken.
 */
export interface TranscriptTranslator {
  /** One result per text, null where it couldn't be translated. */
  translate(
    texts: string[],
    from: TranscriptLanguage,
    to: TranscriptLanguage,
  ): Promise<(string | null)[]>;
}

/** No translation: every line as it was spoken. */
export class NoTranscriptTranslator implements TranscriptTranslator {
  translate(texts: string[]): Promise<(string | null)[]> {
    return Promise.resolve(texts.map(() => null));
  }
}

export const TRANSCRIPT_TRANSLATOR = Symbol('TRANSCRIPT_TRANSLATOR');

export const otherLanguage = (lang: TranscriptLanguage): TranscriptLanguage =>
  lang === 'ur' ? 'en' : 'ur';

export const transcriptTranslatorFactory: Provider = {
  provide: TRANSCRIPT_TRANSLATOR,
  inject: [ConfigService],
  useFactory: (config: ConfigService): TranscriptTranslator => {
    const chosen = config.get<string>('TRANSCRIPT_TRANSLATION') ?? 'none';
    switch (chosen) {
      // A provider goes here, e.g. case 'azure': return new AzureTranslator(...)
      default:
        return new NoTranscriptTranslator();
    }
  },
};
