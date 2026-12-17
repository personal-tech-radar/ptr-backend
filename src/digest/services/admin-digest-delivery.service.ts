import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Repository } from 'typeorm';
import { MailService } from '../../mail/services/mail.service';
import { UserQueryService } from '../../users/services/user-query.service';
import { Digest, DigestDeliveryMode, DigestStatus, DigestType } from '../entities/digest.entity';
import { DigestDeliveryFact } from '../entities/digest-delivery-fact.entity';
import { DigestBootstrapService } from './digest-bootstrap.service';
import { DigestQueryService } from './digest-query.service';
import { PersonalDigestBuilderService } from './personal-digest-builder.service';

export interface AdminDailyDigestDeliveryResult {
  accepted: true;
  sent: boolean;
  digestId: string;
  skipped?: 'empty' | 'unsubscribed';
}

export interface AdminDailyRevisionDeliveryResult extends AdminDailyDigestDeliveryResult {
  originalDigestId: string;
  revisionPeriodKey: string;
  selectionUnchanged?: boolean;
  previewOnly?: boolean;
  items?: Array<{ articleId: string; position: number; direction: string | null }>;
}

@Injectable()
export class AdminDigestDeliveryService {
  constructor(
    private readonly userQueryService: UserQueryService,
    private readonly digestBootstrapService: DigestBootstrapService,
    private readonly personalDigestBuilderService: PersonalDigestBuilderService,
    private readonly digestQueryService: DigestQueryService,
    private readonly mailService: MailService,
    @InjectRepository(Digest) private readonly digestRepo: Repository<Digest>,
    @InjectRepository(DigestDeliveryFact)
    private readonly deliveryFactRepo: Repository<DigestDeliveryFact>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async sendDaily(userId: string, periodKey: string): Promise<AdminDailyDigestDeliveryResult> {
    this.validatePeriodKey(periodKey);
    const user = await this.userQueryService.findById(userId);
    if (!user.emailVerifiedAt || !user.onboardingCompletedAt) {
      throw new BadRequestException('User is not eligible for scheduled digest delivery');
    }
    if (user.digestSubscribed === false) {
      return { accepted: true, sent: false, digestId: '', skipped: 'unsubscribed' };
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    try {
      // Hold a database advisory lock across the duplicate check, build, send, and markSent.
      // This is process-safe and avoids a second request sending the same user/period.
      await queryRunner.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [
        `${userId}:${periodKey}`,
      ]);
      const [existingDigest, existingDelivery] = await Promise.all([
        this.digestRepo.findOne({ where: { userId, type: DigestType.DAILY, periodKey } }),
        this.deliveryFactRepo.findOne({ where: { userId, type: DigestType.DAILY, periodKey } }),
      ]);
      if (existingDigest || existingDelivery) {
        throw new ConflictException(`Daily digest already exists for period ${periodKey}`);
      }

      const digest = await this.digestBootstrapService.buildDailyDigest(userId, periodKey);
      if (digest.status === DigestStatus.SKIPPED_EMPTY) {
        return { accepted: true, sent: false, digestId: digest.id, skipped: 'empty' };
      }
      if (this.isBuildFailedDigest(digest)) {
        throw new ConflictException(`Daily digest build failed for period ${periodKey}`);
      }
      const currentUser = await this.userQueryService.findById(userId);
      if (currentUser.digestSubscribed === false) {
        return { accepted: true, sent: false, digestId: digest.id, skipped: 'unsubscribed' };
      }

      try {
        // The recipient is always the selected user's persisted address; admins cannot override it.
        await this.mailService.sendDigest(
          digest,
          currentUser.email,
          `ptr-daily-${userId}-${periodKey}`,
        );
        await this.digestQueryService.markSent(digest.id, currentUser.email);
        return { accepted: true, sent: true, digestId: digest.id };
      } catch (error) {
        await this.digestQueryService.markFailed(digest.id);
        throw error;
      }
    } finally {
      await queryRunner.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [
        `${userId}:${periodKey}`,
      ]);
      await queryRunner.release();
    }
  }

  async sendDailyRevision(
    userId: string,
    periodKey: string,
    previewOnly = false,
  ): Promise<AdminDailyRevisionDeliveryResult> {
    this.validatePeriodKey(periodKey);
    const user = await this.userQueryService.findById(userId);
    if (!user.emailVerifiedAt || !user.onboardingCompletedAt) {
      throw new BadRequestException('User is not eligible for scheduled digest delivery');
    }

    const original = await this.digestRepo.findOne({
      where: { userId, type: DigestType.DAILY, periodKey },
      relations: ['items'],
    });
    if (!original || original.status !== DigestStatus.SENT) {
      throw new BadRequestException('A sent scheduled Daily Digest is required for comparison');
    }
    const originalFact = await this.deliveryFactRepo.findOne({
      where: { digestId: original.id },
    });
    if (!originalFact) {
      throw new BadRequestException('The original scheduled Daily Digest has no delivery fact');
    }

    const revisionPeriodKey = `revision:${periodKey}`;
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    try {
      await queryRunner.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [
        `${userId}:${revisionPeriodKey}`,
      ]);
      let revision = await this.digestRepo.findOne({
        where: { userId, type: DigestType.DAILY, periodKey: revisionPeriodKey },
        relations: ['items'],
      });
      if (!revision) {
        if (!previewOnly) {
          throw new BadRequestException('Preview the Daily revision before sending it');
        }
        revision = await this.personalDigestBuilderService.buildForUser(
          user,
          DigestType.DAILY,
          revisionPeriodKey,
          {
            mode: DigestDeliveryMode.ADMIN_PREVIEW,
            actualRecipientEmail: user.email,
            windowOverride: {
              periodStart: original.periodStart,
              periodEnd: original.periodEnd,
              isMondayWindow: this.isMondayWindow(periodKey, user.timezone),
            },
          },
        );
        if (revision.status !== DigestStatus.SKIPPED_EMPTY) {
          revision = await this.digestRepo.findOne({
            where: { id: revision.id },
            relations: ['items'],
          });
          if (!revision) {
            throw new BadRequestException('The rebuilt Daily Digest could not be reloaded');
          }
        }
      }
      if (this.isBuildFailedDigest(revision)) {
        throw new ConflictException(`Daily revision build failed for period ${periodKey}`);
      }
      if (revision.status === DigestStatus.SKIPPED_EMPTY) {
        return {
          accepted: true,
          sent: false,
          skipped: 'empty',
          digestId: revision.id,
          originalDigestId: original.id,
          revisionPeriodKey,
          previewOnly: true,
          items: [],
        };
      }

      const selectionUnchanged = this.sameSelection(original, revision);
      const items = (revision.items ?? []).map((item) => ({
        articleId: item.articleId,
        position: item.position,
        direction: item.direction,
      }));
      if (previewOnly) {
        return {
          accepted: true,
          sent: false,
          digestId: revision.id,
          originalDigestId: original.id,
          revisionPeriodKey,
          selectionUnchanged,
          previewOnly: true,
          items,
        };
      }
      if (revision.status === DigestStatus.SENT) {
        throw new ConflictException(`Daily revision already sent for period ${periodKey}`);
      }

      try {
        await this.mailService.sendDigest(
          revision,
          user.email,
          `ptr-daily-revision-${userId}-${periodKey.slice('daily:'.length)}`,
        );
        await this.digestQueryService.markSent(revision.id, user.email);
        return {
          accepted: true,
          sent: true,
          digestId: revision.id,
          originalDigestId: original.id,
          revisionPeriodKey,
          selectionUnchanged,
          items,
        };
      } catch (error) {
        await this.digestQueryService.markFailed(revision.id);
        throw error;
      }
    } finally {
      await queryRunner.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [
        `${userId}:${revisionPeriodKey}`,
      ]);
      await queryRunner.release();
    }
  }

  private isBuildFailedDigest(digest: Digest): boolean {
    return (
      digest.status === DigestStatus.FAILED &&
      (!digest.htmlBody || !digest.textBody || Boolean(digest.buildDebug?.error))
    );
  }

  private sameSelection(original: Digest, revision: Digest): boolean {
    const selection = (digest: Digest) =>
      (digest.items ?? [])
        .map((item) => `${item.position}:${item.articleId}:${item.direction ?? ''}`)
        .sort();
    return JSON.stringify(selection(original)) === JSON.stringify(selection(revision));
  }

  private isMondayWindow(periodKey: string, timezone?: string | null): boolean {
    const date = periodKey.slice('daily:'.length);
    return (
      new Intl.DateTimeFormat('en-US', {
        timeZone: timezone ?? 'UTC',
        weekday: 'short',
      }).format(new Date(`${date}T00:00:00Z`)) === 'Mon'
    );
  }

  private validatePeriodKey(periodKey: string): void {
    const match = /^daily:(\d{4})-(\d{2})-(\d{2})$/.exec(periodKey);
    if (!match) throw new BadRequestException('periodKey must be daily:YYYY-MM-DD');

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (year === 0 || month < 1 || month > 12 || day < 1 || day > daysInMonth) {
      throw new BadRequestException('periodKey must be a real calendar date');
    }
  }
}
