import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { NoShowService } from '../booking/no-show.service';
import { ReminderService } from '../notifications/reminder.service';
import { PreVisitFormReminderService } from '../notifications/pre-visit-form-reminder.service';

/**
 * In-process stand-in for Vercel Cron, loaded only off Vercel (CronModule).
 * Same schedules as apps/api/vercel.json, which Vercel reads as UTC.
 * ScheduleModule logs anything these throw.
 */
@Injectable()
export class CronTimersService {
  constructor(
    private readonly reminderService: ReminderService,
    private readonly noShowService: NoShowService,
    private readonly formReminders: PreVisitFormReminderService,
  ) {}

  @Cron('0 13 * * *', { name: '/internal/cron/reminders', timeZone: 'UTC' })
  async reminders(): Promise<void> {
    await this.reminderService.sendReminders();
    await this.formReminders.sendDayBefore();
  }

  @Cron('0 16 * * *', { name: '/internal/cron/no-shows', timeZone: 'UTC' })
  async noShows(): Promise<void> {
    await this.noShowService.markNoShows();
  }
}
