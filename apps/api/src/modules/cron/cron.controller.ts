import { Controller, Get, UseGuards } from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';
import { CronSecretGuard } from '../../common/guards/cron-secret.guard';
import { AlertRulesService } from '../clinic/alert-rules.service';
import { NoShowService } from '../booking/no-show.service';
import { RefillReminderService } from '../medications/refill-reminder.service';
import { ReminderService } from '../notifications/reminder.service';
import { NotificationQueueService } from '../notifications/notification-queue.service';

/**
 * Called by Vercel Cron on the schedules in apps/api/vercel.json. GET because
 * that is the only method Vercel sends. @Public() only skips the user-session
 * check; CronSecretGuard is what protects these.
 */
@Public()
@UseGuards(CronSecretGuard)
@Controller('internal/cron')
export class CronController {
  constructor(
    private readonly reminderService: ReminderService,
    private readonly noShowService: NoShowService,
    private readonly notificationQueue: NotificationQueueService,
    private readonly alertRules: AlertRulesService,
    private readonly refills: RefillReminderService,
  ) {}

  @Get('reminders')
  async reminders(): Promise<{ reminders: number }> {
    return { reminders: await this.reminderService.sendReminders() };
  }

  @Get('no-shows')
  async noShows(): Promise<{ noShows: number }> {
    return { noShows: await this.noShowService.markNoShows() };
  }

  @Get('reminders-2h')
  async twoHourReminders(): Promise<{ reminders: number }> {
    return { reminders: await this.reminderService.sendTwoHourReminders() };
  }

  @Get('notifications')
  async notifications(): Promise<{ sent: number }> {
    return { sent: await this.notificationQueue.flushDue() };
  }

  @Get('missed-doses')
  async missedDoses(): Promise<{ alerts: number }> {
    return { alerts: await this.alertRules.raiseMissedDoses() };
  }

  @Get('refill-reminders')
  async refillReminders(): Promise<{ reminded: number }> {
    return { reminded: await this.refills.sendDue() };
  }
}
