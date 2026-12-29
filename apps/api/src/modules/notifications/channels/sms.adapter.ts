import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  renderTemplate,
  type TemplateKey,
  type NotificationLocale,
} from '../templates';
import {
  type ChannelAdapter,
  type DeliveryResult,
  type NotificationRecipient,
  SEND_TIMEOUT_MS,
} from './channel-adapter.interface';
import { normalizePhone } from '@careconnect/validation';

// See whatsapp.adapter.ts's FetchResponse comment — same ambient `Response`
// type inconsistency across this monorepo's split @types/node majors.
interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

/** Urdu script needs a Unicode SMS. */
const URDU = /[\u0600-\u06FF]/;
/** 923001234567, as Pakistani aggregators want it, or null for a foreign number. */
const pakistanNumber = (phone: string) => {
  const p = normalizePhone(phone);
  return /^\+923\d{9}$/.test(p) ? p.slice(1) : null;
};

/**
 * SMS via Twilio's REST API (no SDK), or a Pakistani aggregator when
 * SMS_PROVIDER=pk: see .env.example. One adapter, so nothing goes twice.
 */
@Injectable()
export class SmsAdapter implements ChannelAdapter {
  readonly channel = 'sms' as const;
  private readonly logger = new Logger(SmsAdapter.name);

  constructor(private readonly config: ConfigService) {}

  async send(
    recipient: NotificationRecipient,
    templateKey: string,
    payload: Record<string, string>,
    locale: NotificationLocale,
  ): Promise<DeliveryResult> {
    if (!recipient.phone) {
      return { status: 'failed', error: 'no_phone' };
    }

    const body = renderTemplate(templateKey as TemplateKey, locale, payload);
    return this.config.get<string>('SMS_PROVIDER') === 'pk'
      ? this.viaPakistan(recipient.phone, body)
      : this.viaTwilio(recipient.phone, body);
  }

  private async viaTwilio(to: string, body: string): Promise<DeliveryResult> {
    const accountSid = this.config.get<string>('TWILIO_ACCOUNT_SID');
    const authToken = this.config.get<string>('TWILIO_AUTH_TOKEN');
    const from = this.config.get<string>('TWILIO_SMS_FROM');
    if (!accountSid || !authToken || !from) {
      this.logger.warn(
        'SMS not sent — Twilio not configured (see .env.example)',
      );
      return { status: 'failed', error: 'not_configured' };
    }

    try {
      const res = (await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
        {
          method: 'POST',
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
          headers: {
            Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({
            To: to,
            From: from,
            Body: body,
          }),
        },
      )) as unknown as FetchResponse;
      if (!res.ok) {
        return { status: 'failed', error: `twilio_http_${res.status}` };
      }
      const data = (await res.json()) as { sid?: string };
      return { status: 'sent', providerMessageId: data.sid };
    } catch (err) {
      return {
        status: 'failed',
        error: err instanceof Error ? err.message : 'unknown_error',
      };
    }
  }

  private async viaPakistan(
    phone: string,
    body: string,
  ): Promise<DeliveryResult> {
    const url = this.config.get<string>('PK_SMS_URL');
    const apiKey = this.config.get<string>('PK_SMS_API_KEY');
    const sender = this.config.get<string>('PK_SMS_SENDER');
    if (!url || !apiKey || !sender) {
      this.logger.warn(
        'SMS not sent — Pakistani SMS provider not configured (see .env.example)',
      );
      return { status: 'failed', error: 'not_configured' };
    }
    const to = pakistanNumber(phone);
    if (!to) return { status: 'failed', error: 'not_pakistani_number' };
    try {
      // Field names vary by provider: match these to its docs, nothing else changes.
      const res = (await fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          to,
          sender,
          message: body,
          unicode: URDU.test(body),
        }),
      })) as unknown as FetchResponse;
      if (!res.ok)
        return { status: 'failed', error: `pk_sms_http_${res.status}` };
      // Most answer with an id, or an error message (some with a 200).
      const data = (await res.json()) as {
        id?: string | number;
        message_id?: string | number;
        error?: string;
      };
      if (data.error)
        return {
          status: 'failed',
          error: `pk_sms_${String(data.error).slice(0, 60)}`,
        };
      const id = data.id ?? data.message_id;
      return {
        status: 'sent',
        providerMessageId: id == null ? undefined : String(id),
      };
    } catch (err) {
      return {
        status: 'failed',
        error: err instanceof Error ? err.message : 'unknown_error',
      };
    }
  }
}
