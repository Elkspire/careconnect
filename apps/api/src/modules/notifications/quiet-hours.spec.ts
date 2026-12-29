import { Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/pg-proxy';
import type { Database } from '../../common/database/database.module';
import {
  type DispatchParams,
  NotificationDispatcher,
  type QueuedNotification,
} from './notification-dispatcher.service';
import { NotificationQueueService } from './notification-queue.service';

// 23:00 in Pakistan (UTC+5) on 25 Nov; the clinic is quiet 22:00–08:00.
const NIGHT = new Date('2026-11-25T18:00:00.000Z');
const MORNING = new Date('2026-11-26T03:00:00.000Z'); // 08:00 in Pakistan
const EVENING = new Date('2026-11-25T16:00:00.000Z'); // 21:00 in Pakistan
const QUIET = ['22:00:00', '08:00:00'];
const CHANNELS = ['sms', 'whatsapp', 'push', 'push', 'in_app', 'email'];

const PARAMS: DispatchParams = {
  eventType: 'appointment.booked',
  templateKey: 'appointment_booked',
  recipient: { userId: 'user-1', phone: '+923001234567' },
  payload: { practitionerName: 'Dr A', clinicName: 'Clinic', when: 'today' },
  locale: 'en',
  relatedAppointmentId: 'visit-1',
  clinicId: 'clinic-1',
};

type Query = { sql: string; params: unknown[] };

/** A dispatcher whose clinic lookup returns `quiet` (null: no clinic row). */
function dispatcherWith(quiet: unknown[] | null) {
  const queries: Query[] = [];
  const db = drizzle((sql, params) => {
    queries.push({ sql, params });
    const clinicLookup = sql.startsWith('select') && sql.includes('"branches"');
    return Promise.resolve({ rows: clinicLookup && quiet ? [quiet] : [] });
  });
  const sent: string[] = [];
  const adapter = (channel: string) => ({
    channel,
    send: jest.fn(() => {
      sent.push(channel);
      return Promise.resolve({ status: 'sent', providerMessageId: 'p-1' });
    }),
  });
  const adapters = CHANNELS.map(adapter);
  const [sms, whatsapp, push, expoPush, inApp, email] = adapters as never[];
  const dispatcher = new NotificationDispatcher(
    db as unknown as Database,
    sms!,
    whatsapp!,
    push!,
    expoPush!,
    inApp!,
    email!,
  );
  return { dispatcher, queries, sent, adapters };
}

const inserts = (queries: Query[]) =>
  queries.filter((q) => q.sql.startsWith('insert into "notification_log"'));

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation();
  jest.spyOn(Logger.prototype, 'log').mockImplementation();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const setClock = (now: Date) =>
  jest.useFakeTimers({ now, doNotFake: ['nextTick', 'setImmediate'] });

describe('NotificationDispatcher during quiet hours', () => {
  it('holds every channel until the quiet hours end', async () => {
    setClock(NIGHT);
    const { dispatcher, queries, sent } = dispatcherWith(QUIET);

    await dispatcher.dispatch(PARAMS);

    expect(sent).toEqual([]);
    const [insert, ...more] = inserts(queries);
    expect(more).toEqual([]);
    expect(insert!.params.filter((p) => p === 'queued')).toHaveLength(6);
    expect(insert!.params).toContain(MORNING.toISOString());
    // Everything needed to send it later is kept on the row.
    expect(insert!.params).toEqual(
      expect.arrayContaining([
        'appointment_booked',
        'en',
        JSON.stringify(PARAMS.payload),
        JSON.stringify(PARAMS.recipient),
      ]),
    );
  });

  it('drops a message that quiet hours would hold past its use', async () => {
    setClock(NIGHT);
    const { dispatcher, queries, sent } = dispatcherWith(QUIET);

    // The visit starts at 07:30, before the quiet hours end at 08:00.
    await expect(
      dispatcher.dispatch({
        ...PARAMS,
        sendBy: new Date(MORNING.getTime() - 30 * 60_000),
      }),
    ).resolves.toEqual([]);

    expect(sent).toEqual([]);
    expect(inserts(queries)).toEqual([]);
  });

  it('holds a message whose use outlasts the quiet hours', async () => {
    setClock(NIGHT);
    const { dispatcher, queries, sent } = dispatcherWith(QUIET);

    await dispatcher.dispatch({
      ...PARAMS,
      sendBy: new Date(MORNING.getTime() + 60 * 60_000),
    });

    expect(sent).toEqual([]);
    expect(
      inserts(queries)[0]!.params.filter((p) => p === 'queued'),
    ).toHaveLength(6);
  });

  it('sends the 2h reminder straight away, without looking at quiet hours', async () => {
    setClock(NIGHT);
    const { dispatcher, queries, sent } = dispatcherWith(QUIET);

    await dispatcher.dispatch({
      ...PARAMS,
      eventType: 'appointment.reminder.2h',
      templateKey: 'appointment_reminder_2h',
      bypassQuietHours: true,
    });

    expect(sent.sort()).toEqual([...CHANNELS].sort());
    expect(queries.some((q) => q.sql.includes('"branches"'))).toBe(false);
    expect(
      inserts(queries)
        .flatMap((q) => q.params)
        .filter((p) => p === 'queued'),
    ).toEqual([]);
  });

  it.each([
    ['outside the quiet hours', QUIET, EVENING, PARAMS],
    ['when the clinic has none', [null, null], NIGHT, PARAMS],
    ['when the clinic is not found', null, NIGHT, PARAMS],
    [
      'when no clinic is given',
      QUIET,
      NIGHT,
      { ...PARAMS, clinicId: undefined },
    ],
  ])('sends straight away %s', async (_name, quiet, now, params) => {
    setClock(now);
    const { dispatcher, sent } = dispatcherWith(quiet);
    await dispatcher.dispatch(params);
    expect(sent.sort()).toEqual([...CHANNELS].sort());
  });
});

const held = (
  id: string,
  eventType: string,
  appointmentId: string | null,
): QueuedNotification => ({
  id,
  eventType,
  channel: 'sms',
  recipientUserId: 'user-1',
  relatedAppointmentId: appointmentId,
  status: 'queued',
  providerMessageId: null,
  message: 'Hello',
  sendAfter: MORNING,
  templateKey: 'appointment_booked',
  payload: PARAMS.payload,
  locale: 'ur',
  recipient: PARAMS.recipient,
  scheduledEmailId: null,
  error: null,
  createdAt: NIGHT,
});

describe('NotificationDispatcher.deliverQueued', () => {
  it('sends a held row through its own channel, in its own language', async () => {
    const { dispatcher, adapters, queries } = dispatcherWith(null);
    await dispatcher.deliverQueued(held('row-1', 'appointment.booked', null));

    const sms = adapters[0]!;
    expect(sms.send).toHaveBeenCalledWith(
      PARAMS.recipient,
      'appointment_booked',
      PARAMS.payload,
      'ur',
    );
    expect(adapters.slice(1).every((a) => a.send.mock.calls.length === 0)).toBe(
      true,
    );
    const [update] = queries;
    expect(update!.sql).toMatch(
      /^update "notification_log" set "status" = \$1/,
    );
    expect(update!.params).toEqual(
      expect.arrayContaining(['sent', 'p-1', 'row-1']),
    );
  });

  it('marks a row it cannot send as failed', async () => {
    const { dispatcher, adapters, queries } = dispatcherWith(null);
    await dispatcher.deliverQueued({
      ...held('row-2', 'appointment.booked', null),
      recipient: null,
    });
    expect(adapters.every((a) => a.send.mock.calls.length === 0)).toBe(true);
    expect(queries[0]!.params).toEqual(
      expect.arrayContaining(['failed', 'row-2']),
    );
  });
});

describe('NotificationQueueService.flushDue', () => {
  /** Scripted replies, one per query; the proxy driver has no transactions. */
  function queueWith(replies: unknown[][][]) {
    const queries: Query[] = [];
    const db = drizzle((sql, params) => {
      queries.push({ sql, params });
      return Promise.resolve({ rows: replies[queries.length - 1] ?? [] });
    });
    const withTx = Object.assign(db, {
      transaction: <T>(work: (tx: typeof db) => Promise<T>) => work(db),
    });
    const dispatcher = {
      deliverQueued: jest.fn(() => Promise.resolve()),
      markRow: jest.fn(() => Promise.resolve()),
    };
    const queue = new NotificationQueueService(
      withTx as unknown as Database,
      dispatcher as unknown as NotificationDispatcher,
    );
    return { queue, queries, dispatcher };
  }

  // notification_log's columns, in schema order, as the driver returns them.
  const asRow = (r: QueuedNotification) => [
    r.id,
    r.eventType,
    r.channel,
    r.recipientUserId,
    r.relatedAppointmentId,
    r.status,
    r.providerMessageId,
    r.message,
    r.sendAfter!.toISOString(),
    r.templateKey,
    r.payload,
    r.locale,
    r.recipient,
    r.createdAt.toISOString(),
  ];

  it('does nothing when nothing is due', async () => {
    const { queue, queries, dispatcher } = queueWith([[]]);
    await expect(queue.flushDue()).resolves.toBe(0);
    expect(queries).toHaveLength(1);
    expect(dispatcher.deliverQueued).not.toHaveBeenCalled();
  });

  it('claims due rows without waiting on another run, and leases them', async () => {
    setClock(MORNING);
    const row = held('row-1', 'staff.invited', null);
    const { queue, queries } = queueWith([[asRow(row)]]);

    await queue.flushDue();

    expect(queries[0]!.sql).toMatch(
      /where \("notification_log"\."status" = \$1 and "notification_log"\."send_after" <= \$2\) order by "notification_log"\."created_at" asc limit \$3 for update skip locked$/,
    );
    expect(queries[0]!.params).toEqual(['queued', MORNING.toISOString(), 50]);
    expect(queries[1]!.sql).toMatch(
      /^update "notification_log" set "send_after" = \$1 where "notification_log"\."id" in \(\$2\)/,
    );
    expect(queries[1]!.params[0]).toBe(
      new Date(MORNING.getTime() + 10 * 60_000).toISOString(),
    );
  });

  it('drops reminders and no-shows that no longer hold, and sends the rest', async () => {
    const rows = [
      held('reminder-cancelled', 'appointment.reminder.24h', 'visit-1'),
      held('reminder-ok', 'appointment.reminder.24h', 'visit-2'),
      held('no-show-undone', 'appointment.no_show', 'visit-3'),
      held('booked', 'appointment.booked', 'visit-1'),
      held('invite', 'staff.invited', null),
    ];
    const { queue, dispatcher } = queueWith([
      rows.map(asRow),
      [],
      [
        ['visit-1', 'cancelled'],
        ['visit-2', 'booked'],
        ['visit-3', 'completed'],
      ],
    ]);

    await expect(queue.flushDue()).resolves.toBe(5);

    const ids = (calls: unknown[][]) =>
      calls
        .map((c) =>
          typeof c[0] === 'string' ? c[0] : (c[0] as QueuedNotification).id,
        )
        .sort();
    expect(ids(dispatcher.markRow.mock.calls)).toEqual([
      'no-show-undone',
      'reminder-cancelled',
    ]);
    // Called off, not failed: not listed as a delivery problem.
    expect(dispatcher.markRow).toHaveBeenCalledWith(
      'reminder-cancelled',
      'cancelled',
    );
    expect(dispatcher.markRow).toHaveBeenCalledWith(
      'no-show-undone',
      'cancelled',
    );
    expect(ids(dispatcher.deliverQueued.mock.calls)).toEqual([
      'booked',
      'invite',
      'reminder-ok',
    ]);
  });
});
