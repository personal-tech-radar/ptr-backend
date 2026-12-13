import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { QueueService } from '../../queue/services/queue.service';
import { UserQueryService } from '../../users/services/user-query.service';
import {
  addDaysToDateString,
  getLocalDateString,
  getLocalTimeParts,
  zonedEndOfDayExclusiveUTC,
  zonedStartOfDayUTC,
} from '../../common/util/timezone.util';
import { Digest, DigestStatus, DigestType } from '../entities/digest.entity';
import { DigestBootstrapService } from './digest-bootstrap.service';

export interface AdminReplayResult {
  accepted: true;
  friday: string;
  dailyDigestIds: string[];
  weeklyDigestId: string;
}

export interface AdminReplayDailyResult {
  accepted: true;
  date: string;
  digestId: string;
}

@Injectable()
export class AdminDigestReplayService {
  constructor(
    private readonly users: UserQueryService,
    private readonly bootstrap: DigestBootstrapService,
    private readonly queue: QueueService,
    @InjectRepository(Digest) private readonly digestRepo: Repository<Digest>,
    private readonly dataSource: DataSource,
  ) {}

  async replayDaily(
    userId: string,
    date: string,
    administratorId: string,
    administratorEmail: string,
  ): Promise<AdminReplayDailyResult> {
    return this.withReplayLock(`${administratorId}:${userId}:daily:${date}`, async () => {
      const user = await this.users.findById(userId);
      this.validateDate(date, user.timezone!, 'date');
      if (date >= getLocalDateString(new Date(), user.timezone!)) {
        throw new BadRequestException('date must be a completed day in the target user timezone');
      }
      const periodKey = `admin-replay:${administratorId}:daily:${date}`;
      const existing = await this.digestRepo.findOne({
        where: { userId, type: DigestType.DAILY, periodKey },
      });
      const digest =
        existing ??
        (await this.bootstrap.buildAdministratorDatedPreview(
          userId,
          DigestType.DAILY,
          periodKey,
          administratorId,
          administratorEmail,
          {
            periodStart: zonedStartOfDayUTC(date, user.timezone!),
            periodEnd: zonedEndOfDayExclusiveUTC(date, user.timezone!),
          },
          date,
        ));
      if (digest.status !== DigestStatus.SENT) await this.queue.addResendDigestJob(digest.id);
      return { accepted: true, date, digestId: digest.id };
    });
  }

  async replayWorkweek(
    userId: string,
    friday: string,
    administratorId: string,
    administratorEmail: string,
  ): Promise<AdminReplayResult> {
    return this.withReplayLock(`${administratorId}:${userId}:workweek:${friday}`, async () => {
      this.validateFriday(friday);
      const user = await this.users.findById(userId);
      if (friday >= getLocalDateString(new Date(), user.timezone!)) {
        throw new BadRequestException(
          'friday must be a completed date in the target user timezone',
        );
      }
      const dates = Array.from({ length: 5 }, (_, index) => addDaysToDateString(friday, index - 4));
      const dailyDigestIds: string[] = [];

      for (const date of dates) {
        const periodKey = `admin-replay:${administratorId}:daily:${date}`;
        const existing = await this.digestRepo.findOne({
          where: { userId, type: DigestType.DAILY, periodKey },
        });
        const digest =
          existing ??
          (await this.bootstrap.buildAdministratorDatedPreview(
            userId,
            DigestType.DAILY,
            periodKey,
            administratorId,
            administratorEmail,
            {
              periodStart: zonedStartOfDayUTC(date, user.timezone!),
              periodEnd: zonedEndOfDayExclusiveUTC(date, user.timezone!),
              isMondayWindow: date === dates[0],
            },
            date,
          ));
        dailyDigestIds.push(digest.id);
        if (digest.status !== DigestStatus.SENT) await this.queue.addResendDigestJob(digest.id);
      }

      const weeklyPeriodKey = `admin-replay:${administratorId}:weekly:${friday}`;
      const existingWeekly = await this.digestRepo.findOne({
        where: { userId, type: DigestType.WEEKLY, periodKey: weeklyPeriodKey },
      });
      const weekly =
        existingWeekly ??
        (await this.bootstrap.buildAdministratorDatedPreview(
          userId,
          DigestType.WEEKLY,
          weeklyPeriodKey,
          administratorId,
          administratorEmail,
          {
            periodStart: zonedStartOfDayUTC(dates[0], user.timezone!),
            periodEnd: zonedEndOfDayExclusiveUTC(friday, user.timezone!),
          },
          friday,
          dailyDigestIds,
        ));
      if (weekly.status !== DigestStatus.SENT) await this.queue.addResendDigestJob(weekly.id);
      return { accepted: true, friday, dailyDigestIds, weeklyDigestId: weekly.id };
    });
  }

  private async withReplayLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    try {
      await queryRunner.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [
        `admin-digest-replay:${key}`,
      ]);
      return await operation();
    } finally {
      await queryRunner.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [
        `admin-digest-replay:${key}`,
      ]);
      await queryRunner.release();
    }
  }

  private validateFriday(date: string): void {
    this.validateDate(date, 'UTC', 'friday');
    // Workweek validation is performed against the target user's timezone by replayWorkweek.
    // The date itself is a calendar date, so UTC is sufficient for the weekday invariant.
    if (getLocalTimeParts(zonedStartOfDayUTC(date, 'UTC'), 'UTC').weekday !== 'Fri') {
      throw new BadRequestException('friday must be a Friday');
    }
  }

  private validateDate(date: string, timezone: string, field: string): void {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!match) throw new BadRequestException(`${field} must be YYYY-MM-DD`);
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (year === 0 || month < 1 || month > 12 || day < 1 || day > daysInMonth) {
      throw new BadRequestException(`${field} must be a real calendar date`);
    }
    if (
      field === 'friday' &&
      getLocalTimeParts(zonedStartOfDayUTC(date, timezone), timezone).weekday !== 'Fri'
    ) {
      throw new BadRequestException('friday must be a Friday');
    }
  }
}
