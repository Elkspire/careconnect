import { Inject, Injectable, Logger } from '@nestjs/common';
import type { NotificationPreferences } from '@careconnect/validation';
import { DRIZZLE, type Database } from '../../common/database/database.module';
import {
  authUsers,
  clinics,
  notificationLog,
  notificationPreferences,
} from '../../common/database/schema';
import { EmailAdapter } from './channels/email.adapter';
import { ExpoPushAdapter } from './channels/expo-push.adapter';
import { InAppAdapter } from './channels/in-app.adapter';
import type {
  ChannelAdapter,
  NotificationRecipient,
} from './channels/channel-adapter.interface';
import { PushAdapter } from './channels/push.adapter';
import { SmsAdapter } from './channels/sms.adapter';
import { WhatsAppAdapter } from './channels/whatsapp.adapter';
import {
  renderTemplate,
  type TemplateKey,
  type NotificationLocale,
  toNotificationLocale,
} from './templates';
import {
  followsPreferences,
  heldByOwnQuietHours,
  preferencesFrom,
  wantsChannel,
} from './preferences';
import { quietUntil } from '../booking/availability';
import { eq, sql } from 'drizzle-orm';
import { DeliveryResult } from './channels/channel-adapter.interface';

export interface DispatchParams {
  eventType: string;
  templateKey: TemplateKey;
  recipient: NotificationRecipient;
  payload: Record<string, string>;
  locale: NotificationLocale;
  relatedAppointmentId?: string;
  clinicId?: string;
  bypassQuietHours?: boolean;
  /**
   * Worthless after this (a reminder about a visit that has started). If
   * quiet hours would hold it until then, it isn't sent or kept at all.
   */
  sendBy?: Date;
  /** Only these channels (e.g. the token slip: email only), still within the patient's own choices. Left out: all of them. */
  channels?: ChannelAdapter['channel'][];
}

export interface DispatchResult {
  channel: ChannelAdapter['channel'];
  status: 'sent' | 'failed' | 'queued';
  /** Why it failed: 'not_configured', 'no_phone', the provider's answer. */
  error?: string;
}

/** Patients a clinic registered may have no sign-in: their messages are logged without one. */
const accountOrNone = (userId: string) =>
  sql<
    string | null
  >`(select ${authUsers.id} from ${authUsers} where ${authUsers.id} = ${userId})`;

export type QueuedNotification = typeof notificationLog.$inferSelect;

/**
 * Fans out to every channel — WhatsApp/SMS/in-app are all primary channels
 * per the product doc, not a try-then-fallback chain, so every enabled
 * adapter is dispatched in parallel regardless of the others' outcomes.
 * Every attempt writes a notification_log row (see 0001_init.sql), giving
 * one place to debug delivery failures per channel.
 */
@Injectable()
export class NotificationDispatcher {
  private readonly logger = new Logger(NotificationDispatcher.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    private readonly smsAdapter: SmsAdapter,
    private readonly whatsAppAdapter: WhatsAppAdapter,
    private readonly pushAdapter: PushAdapter,
    private readonly expoPushAdapter: ExpoPushAdapter,
    private readonly inAppAdapter: InAppAdapter,
    private readonly emailAdapter: EmailAdapter,
  ) {}

  private get adapters(): ChannelAdapter[] {
    return [
      this.smsAdapter,
      this.whatsAppAdapter,
      this.pushAdapter,
      this.expoPushAdapter,
      this.inAppAdapter,
      this.emailAdapter,
    ];
  }

  /**
   * Resolves once every channel has finished, whether or not it worked,
   * with each channel's outcome ('queued' when held for quiet hours).
   */
  async dispatch(params: DispatchParams): Promise<DispatchResult[]> {
    const message = renderTemplate(
      params.templateKey,
      params.locale,
      params.payload,
    );

    // The patient's own choices, within any channels the sender limited it to.
    const prefs = followsPreferences(params.templateKey)
      ? await this.preferencesOf(params.recipient.userId)
      : null;
    const adapters = this.adapters.filter(
      (a) =>
        (params.channels?.includes(a.channel) ?? true) &&
        (!prefs ||
          wantsChannel(
            prefs,
            params.templateKey,
            a.channel,
            !!params.recipient.phone,
          )),
    );

    const holdUntil = await this.quietHoursEnd(params, prefs);
    if (holdUntil && params.sendBy && holdUntil >= params.sendBy) {
      return [];
    }
    if (holdUntil) {
      await this.db.insert(notificationLog).values(
        adapters.map((adapter) => ({
          eventType: params.eventType,
          channel: adapter.channel,
          recipientUserId: accountOrNone(params.recipient.userId),
          relatedAppointmentId: params.relatedAppointmentId,
          status: 'queued' as const,
          message,
          sendAfter: holdUntil,
          templateKey: params.templateKey,
          payload: params.payload,
          locale: params.locale,
          recipient: params.recipient,
        })),
      );
      return adapters.map((a) => ({
        channel: a.channel,
        status: 'queued' as const,
      }));
    }

    // allSettled, not all: the first channel to throw would end the wait
    // while the others are still sending.
    const results = await Promise.allSettled(
      adapters.map(async (adapter) => {
        let result: DeliveryResult;
        try {
          result = await adapter.send(
            params.recipient,
            params.templateKey,
            params.payload,
            params.locale,
          );
        } catch (e) {
          const error = e as Error;
          this.logger.error(
            `${params.eventType} via ${adapter.channel} failed: ${error.message}`,
            error.stack,
          );
          result = {
            status: 'failed',
            error: error.message || 'unknown_error',
          };
        }
        await this.db.insert(notificationLog).values({
          eventType: params.eventType,
          channel: adapter.channel,
          recipientUserId: accountOrNone(params.recipient.userId),
          relatedAppointmentId: params.relatedAppointmentId,
          status: result.status,
          providerMessageId: result.providerMessageId,
          error: result.error,
          message,
        });
        return result;
      }),
    );
    results.forEach((result, i) => {
      if (result.status === 'rejected') {
        const error = result.reason as Error;
        this.logger.error(
          `${params.eventType} via ${adapters[i]!.channel} failed: ${error.message}`,
          error.stack,
        );
      }
    });
    return results.map((r, i) => {
      const { channel } = adapters[i]!;
      if (r.status === 'rejected') return { channel, status: 'failed' };
      const { status, error } = r.value;
      return { channel, status, ...(error && { error }) };
    });
  }

  async preferencesOf(userId: string): Promise<NotificationPreferences> {
    const [row] = await this.db
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, userId))
      .limit(1);
    return preferencesFrom(row);
  }

  /** The later of the clinic's and the patient's own. */
  private async quietHoursEnd(
    params: DispatchParams,
    prefs: NotificationPreferences | null,
  ): Promise<Date | null> {
    if (params.bypassQuietHours) return null;
    const own =
      prefs && heldByOwnQuietHours(params.templateKey)
        ? quietUntil(prefs.quietStart, prefs.quietEnd, new Date())
        : null;
    const theirs = await this.clinicQuietHoursEnd(params.clinicId);
    if (!own || !theirs) return own ?? theirs;
    return own > theirs ? own : theirs;
  }

  private async clinicQuietHoursEnd(
    clinicId: string | undefined,
  ): Promise<Date | null> {
    if (!clinicId) return null;
    const [clinic] = await this.db
      .select({ quietStart: clinics.quietStart, quietEnd: clinics.quietEnd })
      .from(clinics)
      .where(eq(clinics.id, clinicId))
      .limit(1);
    return clinic
      ? quietUntil(clinic.quietStart, clinic.quietEnd, new Date())
      : null;
  }

  async deliverQueued(row: QueuedNotification): Promise<void> {
    const adapter = this.adapters.find((a) => a.channel === row.channel);
    try {
      if (!adapter || !row.recipient || !row.templateKey || !row.payload) {
        throw new Error('held row is missing what it needs to send');
      }
      const result = await adapter.send(
        row.recipient,
        row.templateKey,
        row.payload,
        toNotificationLocale(row.locale ?? undefined),
      );
      await this.markRow(
        row.id,
        result.status,
        result.providerMessageId,
        result.error,
      );
    } catch (e) {
      const error = e as Error;
      this.logger.error(
        `held ${row.eventType} via ${row.channel} failed: ${error.message}`,
        error.stack,
      );
      await this.markRow(row.id, 'failed', undefined, error.message);
    }
  }

  async markRow(
    id: string,
    status: 'sent' | 'failed' | 'cancelled',
    providerMessageId?: string,
    error?: string,
  ) {
    await this.db
      .update(notificationLog)
      .set({ status, providerMessageId, sendAfter: null, error: error ?? null })
      .where(eq(notificationLog.id, id));
  }
}
