import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, type Transporter } from 'nodemailer';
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

const SUBJECTS: Partial<
  Record<
    TemplateKey,
    Record<NotificationLocale, (p: Record<string, string>) => string>
  >
> = {
  staff_invited: {
    en: (p) => `You've been added to ${p.clinicName} on CareConnect`,
    ur: (p) => `آپ کو کیئر کنیکٹ پر ${p.clinicName} میں شامل کیا گیا ہے`,
    'ur-Latn': (p) =>
      `Aap ko CareConnect par ${p.clinicName} mein shaamil kiya gaya hai`,
  },
  visit_token: {
    en: (p) => `Your token at ${p.clinicName}: ${p.token}`,
    ur: (p) => `${p.clinicName} میں آپ کا ٹوکن: ${p.token}`,
    'ur-Latn': (p) => `${p.clinicName} mein aap ka token: ${p.token}`,
  },
  day_closed: {
    en: (p) => `Day closed at ${p.clinicName}: ${p.day}`,
    ur: (p) => `${p.clinicName} میں دن بند: ${p.day}`,
    'ur-Latn': (p) => `${p.clinicName} mein din band: ${p.day}`,
  },
  payment_receipt: {
    en: (p) => `Your receipt from ${p.clinicName}: ${p.receipt}`,
    ur: (p) => `${p.clinicName} کی رسید: ${p.receipt}`,
    'ur-Latn': (p) => `${p.clinicName} ki receipt: ${p.receipt}`,
  },
  visit_summary: {
    en: (p) => `Your visit summary from ${p.clinicName}`,
    ur: (p) => `${p.clinicName} سے آپ کے معائنے کا خلاصہ`,
    'ur-Latn': (p) => `${p.clinicName} se aap ke muaine ka khulasa`,
  },
  // What the task says and who it's about stay in the app, as in the message.
  task_assigned: {
    en: (p) => `A new task for you at ${p.clinicName}`,
    ur: (p) => `${p.clinicName} میں آپ کے لیے نیا کام`,
    'ur-Latn': (p) => `${p.clinicName} mein aap ke liye naya kaam`,
  },
  // No name or symptom, as in the message.
  red_flag_reported: {
    en: (p) => `Urgent: red-flag symptom reported at ${p.clinicName}`,
    ur: (p) => `فوری: ${p.clinicName} میں خطرے کی علامت کی اطلاع`,
    'ur-Latn': (p) => `Fori: ${p.clinicName} mein khatre ki alamat ki ittila`,
  },
  refill_due: {
    en: (p) =>
      p.count === '1'
        ? 'A medicine is running low'
        : `${p.count} medicines are running low`,
    ur: (p) =>
      p.count === '1'
        ? 'ایک دوا ختم ہونے والی ہے'
        : `${p.count} دوائیں ختم ہونے والی ہیں`,
    'ur-Latn': (p) =>
      p.count === '1'
        ? 'Ek dawa khatam hone wali hai'
        : `${p.count} dawaein khatam hone wali hain`,
  },
  refill_last_day: {
    en: (p) =>
      p.count === '1'
        ? 'A medicine runs out tomorrow'
        : `${p.count} medicines run out tomorrow`,
    ur: (p) =>
      p.count === '1'
        ? 'ایک دوا کل ختم ہو جائے گی'
        : `${p.count} دوائیں کل ختم ہو جائیں گی`,
    'ur-Latn': (p) =>
      p.count === '1'
        ? 'Ek dawa kal khatam ho jayegi'
        : `${p.count} dawaiyan kal khatam ho jayengi`,
  },
  pre_visit_form_24h: {
    en: () => 'Please fill in your pre-visit form',
    ur: () => 'اپائنٹمنٹ سے پہلے کا فارم بھر دیں',
    'ur-Latn': () => 'Appointment se pehle ka form bhar dein',
  },
  pre_visit_form_2h: {
    en: () => 'Please fill in your pre-visit form',
    ur: () => 'اپائنٹمنٹ سے پہلے کا فارم بھر دیں',
    'ur-Latn': () => 'Appointment se pehle ka form bhar dein',
  },
  payment_refunded: {
    en: (p) => `${p.from} has refunded your payment`,
    ur: (p) => `${p.from} نے آپ کی ادائیگی واپس کر دی`,
    'ur-Latn': (p) => `${p.from} ne aap ki adaigi wapas kar di`,
  },
  bill_sent: {
    en: (p) => `A bill from ${p.clinicName}`,
    ur: (p) => `${p.clinicName} کی طرف سے بل`,
    'ur-Latn': (p) => `${p.clinicName} ki taraf se bill`,
  },
  lab_report_ready: {
    en: (p) => `Your lab report from ${p.clinicName} is ready`,
    ur: (p) => `${p.clinicName} سے آپ کی لیب رپورٹ تیار ہے`,
    'ur-Latn': (p) => `${p.clinicName} se aap ki lab report tayyar hai`,
  },
  appointment_no_show: {
    en: (p) => `Sorry we missed you at ${p.clinicName}. Book again?`,
    ur: (p) => `${p.clinicName} میں دوبارہ اپائنٹمنٹ بک کریں`,
    'ur-Latn': (p) => `${p.clinicName} mein dobara appointment book karein`,
  },
  appointment_delayed: {
    en: (p) =>
      `${p.practitionerName} is running about ${p.minutes} minutes late`,
    ur: (p) => `${p.practitionerName} تقریباً ${p.minutes} منٹ تاخیر سے ہیں`,
    'ur-Latn': (p) =>
      `${p.practitionerName} taqreeban ${p.minutes} minute late hain`,
  },
  clinic_email: {
    en: (p) => p.subject ?? 'CareConnect',
    ur: (p) => p.subject ?? 'CareConnect',
    'ur-Latn': (p) => p.subject ?? 'CareConnect',
  },
  call_guest_invite: {
    en: (p) => `Join ${p.personName}'s video visit now`,
    ur: (p) => `${p.personName} کی ویڈیو ملاقات میں ابھی شامل ہوں`,
    'ur-Latn': (p) => `${p.personName} ki video mulaqat mein abhi shamil hon`,
  },
  chat_reply: {
    en: (p) => `${p.clinicName} replied to your message`,
    ur: (p) => `${p.clinicName} نے آپ کے پیغام کا جواب دیا`,
    'ur-Latn': (p) => `${p.clinicName} ne aap ke paigham ka jawab diya`,
  },
  chat_declined: {
    en: (p) => `${p.clinicName} can't answer this by chat`,
    ur: (p) => `${p.clinicName} اس کا جواب چیٹ پر نہیں دے سکتا`,
    'ur-Latn': (p) => `${p.clinicName} is ka jawab chat par nahin de sakta`,
  },
};

const SIGN_IN_LINE: Record<NotificationLocale, string> = {
  en: 'Sign in here:',
  ur: 'یہاں سائن ان کریں:',
  'ur-Latn': 'Yahan sign in karein:',
};

/** Sent to someone without an account: its own link is the only one. */
const NO_SIGN_IN: ReadonlySet<TemplateKey> = new Set<TemplateKey>([
  'call_guest_invite',
]);

/**
 * Sends via plain SMTP (Gmail app password, Resend SMTP, etc. — see
 * .env.example). Only reaches recipients the caller gave an email for;
 * like SmsAdapter without a phone, it logs a failed attempt and moves on.
 */
@Injectable()
export class EmailAdapter implements ChannelAdapter {
  readonly channel = 'email' as const;
  private readonly logger = new Logger(EmailAdapter.name);
  private transporter: Transporter | null = null;

  constructor(private readonly config: ConfigService) {}

  async send(
    recipient: NotificationRecipient,
    templateKey: string,
    payload: Record<string, string>,
    locale: NotificationLocale,
  ): Promise<DeliveryResult> {
    if (!recipient.email) {
      return { status: 'failed', error: 'no_email' };
    }

    const host = this.config.get<string>('SMTP_HOST');
    const user = this.config.get<string>('SMTP_USER');
    const pass = this.config.get<string>('SMTP_PASS');
    const from = this.config.get<string>('SMTP_FROM') ?? user;
    if (!host || !user || !pass) {
      this.logger.warn(
        'Email not sent — SMTP not configured (see .env.example)',
      );
      return { status: 'failed', error: 'not_configured' };
    }

    if (!this.transporter) {
      const port = Number(this.config.get<string>('SMTP_PORT') ?? 465);
      this.transporter = createTransport({
        host,
        port,
        // 465 is implicit TLS; 587 upgrades via STARTTLS instead.
        secure: port === 465,
        auth: { user, pass },
        dnsTimeout: SEND_TIMEOUT_MS,
        connectionTimeout: SEND_TIMEOUT_MS,
        greetingTimeout: SEND_TIMEOUT_MS,
        socketTimeout: SEND_TIMEOUT_MS,
      });
    }

    const key = templateKey as TemplateKey;
    const body = renderTemplate(key, locale, payload);
    const webOrigin = this.config.get<string>('WEB_ORIGIN');
    // Plain text with one bare link — no HTML, no tracking, nothing that
    // pushes the spam score up (see the iCloud junk-folder issue).
    // A message with its own link (it asks them to sign in if need be) gets no other.
    const text =
      webOrigin &&
      !payload.bookUrl &&
      !payload.summaryUrl &&
      !NO_SIGN_IN.has(key)
        ? `${body}\n\n${SIGN_IN_LINE[locale]} ${webOrigin}/${locale}/login`
        : body;

    try {
      const info = await this.transporter.sendMail({
        from,
        to: recipient.email,
        subject: SUBJECTS[key]?.[locale](payload) ?? 'CareConnect',
        text,
      });
      return { status: 'sent', providerMessageId: info.messageId };
    } catch (err) {
      this.logger.warn(
        // Never the address: no patient data in the logs.
        `Email (${key}) failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        status: 'failed',
        error: err instanceof Error ? err.message : 'unknown_error',
      };
    }
  }
}
