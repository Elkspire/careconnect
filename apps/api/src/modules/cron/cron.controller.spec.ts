import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DRIZZLE } from '../../common/database/database.module';
import { ClinicRoleGuard } from '../../common/guards/clinic-role.guard';
import { SupabaseAuthGuard } from '../../common/guards/supabase-auth.guard';
import { AlertRulesService } from '../clinic/alert-rules.service';
import { NoShowService } from '../booking/no-show.service';
import { RefillReminderService } from '../medications/refill-reminder.service';
import { ReminderService } from '../notifications/reminder.service';
import { PreVisitFormReminderService } from '../notifications/pre-visit-form-reminder.service';
import { CronController } from './cron.controller';
import { NotificationQueueService } from '../notifications/notification-queue.service';

const SECRET = 'a-cron-secret-for-tests';
// The "runs only …" tests below pick routes by position: add new ones at the end.
const ROUTES = [
  '/internal/cron/reminders',
  '/internal/cron/no-shows',
  '/internal/cron/reminders-2h',
  '/internal/cron/notifications',
  '/internal/cron/missed-doses',
  '/internal/cron/refill-reminders',
];

describe('CronController', () => {
  const sendTwoHourReminders = jest.fn(() => Promise.resolve(4));
  const sendReminders = jest.fn(() => Promise.resolve(3));
  const markNoShows = jest.fn(() => Promise.resolve(2));
  const flushDue = jest.fn(() => Promise.resolve(5));
  const raiseMissedDoses = jest.fn(() => Promise.resolve(6));
  const sendDue = jest.fn(() => Promise.resolve(7));
  const sendDayBefore = jest.fn(() => Promise.resolve(8));
  const sendTwoHoursBefore = jest.fn(() => Promise.resolve(9));
  let secret: string | undefined;
  let app: INestApplication<App>;

  // Over real HTTP, behind the same global guards as AppModule.
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CronController],
      providers: [
        {
          provide: ReminderService,
          useValue: { sendReminders, sendTwoHourReminders },
        },
        { provide: NoShowService, useValue: { markNoShows } },
        { provide: ConfigService, useValue: { get: () => secret } },
        { provide: DRIZZLE, useValue: {} },
        { provide: APP_GUARD, useClass: SupabaseAuthGuard },
        { provide: APP_GUARD, useClass: ClinicRoleGuard },
        { provide: NotificationQueueService, useValue: { flushDue } },
        { provide: AlertRulesService, useValue: { raiseMissedDoses } },
        { provide: RefillReminderService, useValue: { sendDue } },
        {
          provide: PreVisitFormReminderService,
          useValue: { sendDayBefore, sendTwoHoursBefore },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useLogger(false);
    await app.init();
  });

  afterAll(() => app.close());

  beforeEach(() => {
    secret = SECRET;
    jest.clearAllMocks();
  });

  const call = (path: string, authorization?: string) => {
    const req = request(app.getHttpServer()).get(path);
    return authorization === undefined
      ? req
      : req.set('Authorization', authorization);
  };

  const expectNothingRan = () => {
    expect(sendReminders).not.toHaveBeenCalled();
    expect(markNoShows).not.toHaveBeenCalled();
    expect(sendTwoHourReminders).not.toHaveBeenCalled();
    expect(flushDue).not.toHaveBeenCalled();
    expect(raiseMissedDoses).not.toHaveBeenCalled();
    expect(sendDue).not.toHaveBeenCalled();
    expect(sendDayBefore).not.toHaveBeenCalled();
    expect(sendTwoHoursBefore).not.toHaveBeenCalled();
  };

  describe.each(ROUTES)('%s', (path) => {
    it.each([
      ['no header', undefined],
      ['an empty header', ''],
      ['the wrong secret', 'Bearer wrong'],
      ['the secret without Bearer', SECRET],
      ['only the start of the secret', `Bearer ${SECRET.slice(0, -1)}`],
      ['the secret plus more', `Bearer ${SECRET}x`],
    ])('refuses %s', async (_name, authorization) => {
      await call(path, authorization).expect(401);
      expectNothingRan();
    });

    it.each([undefined, ''])(
      'refuses everything while CRON_SECRET is %p',
      async (unset) => {
        secret = unset;
        for (const header of [
          undefined,
          'Bearer ',
          'Bearer undefined',
          `Bearer ${SECRET}`,
        ]) {
          await call(path, header).expect(401);
        }
        expectNothingRan();
      },
    );

    it('only answers GET', async () => {
      await request(app.getHttpServer())
        .post(path)
        .set('Authorization', `Bearer ${SECRET}`)
        .expect(404);
      expectNothingRan();
    });
  });

  it('runs only the reminders, with the pre-visit form ones', async () => {
    await call(ROUTES[0]!, `Bearer ${SECRET}`)
      .expect(200)
      .expect({ reminders: 3, formReminders: 8 });
    expect(sendReminders).toHaveBeenCalledTimes(1);
    expect(sendDayBefore).toHaveBeenCalledTimes(1);
    expect(sendTwoHoursBefore).not.toHaveBeenCalled();
    expect(markNoShows).not.toHaveBeenCalled();
  });

  it('runs only the refill reminders', async () => {
    await call(ROUTES[5]!, `Bearer ${SECRET}`)
      .expect(200)
      .expect({ reminded: 7 });
    expect(sendDue).toHaveBeenCalledTimes(1);
    expect(raiseMissedDoses).not.toHaveBeenCalled();
  });

  it('runs only the no-shows', async () => {
    await call(ROUTES[1]!, `Bearer ${SECRET}`)
      .expect(200)
      .expect({ noShows: 2 });
    expect(markNoShows).toHaveBeenCalledTimes(1);
    expect(sendReminders).not.toHaveBeenCalled();
  });

  it('runs only the 2h reminders, with the pre-visit form ones', async () => {
    jest.spyOn(ReminderService, 'inLateWindow').mockReturnValueOnce(false);
    await call(ROUTES[2]!, `Bearer ${SECRET}`).expect(200).expect({
      reminders: 4,
      formReminders: 9,
      lateReminders: 0,
      lateFormReminders: 0,
    });
    expect(sendTwoHourReminders).toHaveBeenCalledTimes(1);
    expect(sendTwoHoursBefore).toHaveBeenCalledTimes(1);
    expect(sendDayBefore).not.toHaveBeenCalled();
    expect(sendReminders).not.toHaveBeenCalled();
    expect(markNoShows).not.toHaveBeenCalled();
  });

  it("in the evening, also sends tomorrow's reminders to visits booked late", async () => {
    jest.spyOn(ReminderService, 'inLateWindow').mockReturnValueOnce(true);
    await call(ROUTES[2]!, `Bearer ${SECRET}`).expect(200).expect({
      reminders: 4,
      formReminders: 9,
      lateReminders: 3,
      lateFormReminders: 8,
    });
    expect(sendReminders).toHaveBeenCalledTimes(1);
    expect(sendDayBefore).toHaveBeenCalledTimes(1);
    expect(markNoShows).not.toHaveBeenCalled();
  });

  it('runs only the held-notification release', async () => {
    await call(ROUTES[3]!, `Bearer ${SECRET}`).expect(200).expect({ sent: 5 });
    expect(flushDue).toHaveBeenCalledTimes(1);
    expect(sendReminders).not.toHaveBeenCalled();
    expect(sendTwoHourReminders).not.toHaveBeenCalled();
    expect(markNoShows).not.toHaveBeenCalled();
  });

  it('runs only the missed-dose check', async () => {
    await call(ROUTES[4]!, `Bearer ${SECRET}`)
      .expect(200)
      .expect({ alerts: 6 });
    expect(raiseMissedDoses).toHaveBeenCalledTimes(1);
    expect(sendReminders).not.toHaveBeenCalled();
    expect(markNoShows).not.toHaveBeenCalled();
    expect(flushDue).not.toHaveBeenCalled();
  });

  it('reports a failed run as an error', async () => {
    sendReminders.mockRejectedValueOnce(new Error('database is down'));
    await call(ROUTES[0]!, `Bearer ${SECRET}`).expect(500);
  });
});
