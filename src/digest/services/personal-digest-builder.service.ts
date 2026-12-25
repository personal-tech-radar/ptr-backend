import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { And, Between, In, IsNull, LessThan, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { ArticleAnalysis } from '../../ai-analysis/entities/article-analysis.entity';
import { ArticleTechnologyInterest } from '../../ai-analysis/entities/article-technology-interest.entity';
import { Article, ArticleStatus } from '../../articles/entities/article.entity';
import {
  ArticleMaterialType,
  ContentClassification,
} from '../../ai-analysis/entities/article-analysis.entity';
import { LoggingService } from '../../common/logging/logging.service';
import { MetricsService } from '../../common/metrics/metrics.service';
import {
  addDaysToDateString,
  getLocalDateString,
  getLocalTimeParts,
  zonedStartOfDayUTC,
} from '../../common/util/timezone.util';
import { RelevanceScoringService } from '../../scoring/services/relevance-scoring.service';
import { UserScoringProfileService } from '../../scoring/services/user-scoring-profile.service';
import { resolveDirection } from '../../scoring/scoring.types';
import {
  SourceCandidate,
  SourceCandidateStatus,
} from '../../sources/entities/source-candidate.entity';
import { SourceIngestionAttempt } from '../../sources/entities/source-ingestion-attempt.entity';
import {
  Source,
  SourceDirection,
  SourceMaturity,
  SourceRole,
  SourceStatus,
  SourceType,
} from '../../sources/entities/source.entity';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { TechnologyInterestQueryService } from '../../taxonomy/services/technology-interest-query.service';
import { PersonalArticleLinkContext } from '../../user-actions/entities/personal-article-link.entity';
import { PermanentArticleActionType } from '../../user-actions/entities/permanent-article-action.entity';
import { PermanentArticleActionService } from '../../user-actions/services/permanent-article-action.service';
import { PersonalArticleLinkService } from '../../user-actions/services/personal-article-link.service';
import { User } from '../../users/entities/user.entity';
import {
  DigestStats,
  PersonalDigestCandidate,
  PersonalDigestConfig,
  PersonalDigestScoredCandidate,
} from '../digest.types';
import { DigestDirection, DigestItem } from '../entities/digest-item.entity';
import { Digest, DigestDeliveryMode, DigestStatus, DigestType } from '../entities/digest.entity';
import { DigestDeliveryFact } from '../entities/digest-delivery-fact.entity';
import {
  AiDigestService,
  PersonalDigestBatchCandidate,
  PersonalDigestBatchOptions,
} from './ai-digest.service';
import { DigestEmailItem, EmailTemplateService } from './email-template.service';
import { getDigestCandidateThresholds } from '../digest-config';

const CONFIG: Record<DigestType, PersonalDigestConfig> = {
  [DigestType.DAILY]: { periodHours: 24, articlesPerDirection: 3, subjectSuffix: 'Daily Digest' },
  [DigestType.WEEKLY]: {
    periodHours: 168,
    articlesPerDirection: 6,
    subjectSuffix: 'Weekly Digest',
  },
};

const DAILY_PERIOD_KEY_PATTERN = /^daily:(\d{4})-(\d{2})-(\d{2})$/;

function isValidCalendarDate(yearText: string, monthText: string, dayText: string): boolean {
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  return (
    year > 0 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= new Date(Date.UTC(year, month, 0)).getUTCDate()
  );
}

@Injectable()
export class PersonalDigestBuilderService {
  private readonly logger = new LoggingService(PersonalDigestBuilderService.name);
  private readonly candidateThresholds = getDigestCandidateThresholds();

  constructor(
    @InjectRepository(ArticleAnalysis) private readonly analysisRepo: Repository<ArticleAnalysis>,
    @InjectRepository(ArticleTechnologyInterest)
    private readonly articleTechnologyInterestRepo: Repository<ArticleTechnologyInterest>,
    @InjectRepository(Article) private readonly articleRepo: Repository<Article>,
    @InjectRepository(Source) private readonly sourceRepo: Repository<Source>,
    @InjectRepository(SourceCandidate) private readonly candidateRepo: Repository<SourceCandidate>,
    @InjectRepository(SourceIngestionAttempt)
    private readonly ingestionAttemptRepo: Repository<SourceIngestionAttempt>,
    @InjectRepository(Digest) private readonly digestRepo: Repository<Digest>,
    @InjectRepository(DigestItem) private readonly digestItemRepo: Repository<DigestItem>,
    private readonly userScoringProfileService: UserScoringProfileService,
    private readonly relevanceScoringService: RelevanceScoringService,
    private readonly personalArticleLinkService: PersonalArticleLinkService,
    private readonly permanentActionService: PermanentArticleActionService,
    private readonly aiDigestService: AiDigestService,
    private readonly emailTemplateService: EmailTemplateService,
    private readonly metricsService: MetricsService,
    private readonly technologyInterestQueryService: TechnologyInterestQueryService,
    @InjectRepository(DigestDeliveryFact)
    private readonly deliveryFactRepo: Repository<DigestDeliveryFact>,
  ) {}

  async buildForUser(
    user: User,
    type: DigestType,
    requestedPeriodKey?: string,
    delivery: {
      mode?: DigestDeliveryMode;
      triggeringAdministratorId?: string;
      actualRecipientEmail?: string;
      windowOverride?: {
        periodStart: Date;
        periodEnd: Date;
        isMondayWindow?: boolean;
      };
      subjectDate?: string;
      weeklyPreviewDigestIds?: string[];
      aiBatchOptions?: PersonalDigestBatchOptions;
    } = {},
  ): Promise<Digest> {
    const deliveryMode = delivery.mode ?? DigestDeliveryMode.SCHEDULED;
    const periodKey =
      requestedPeriodKey ?? `${type}:${getLocalDateString(new Date(), user.timezone!)}`;
    const existing = await this.digestRepo.findOne({ where: { userId: user.id, type, periodKey } });
    if (existing) return existing;

    const config = CONFIG[type];
    const { periodStart, periodEnd } =
      delivery.windowOverride ??
      (type === DigestType.WEEKLY
        ? this.weeklyWindow(user.timezone!, periodKey)
        : this.dailyWindow(user.timezone!, periodKey, config.periodHours));
    const previous =
      type === DigestType.DAILY
        ? await this.digestRepo.findOne({
            where: {
              userId: user.id,
              type,
              status: DigestStatus.SENT,
              deliveryMode: DigestDeliveryMode.SCHEDULED,
            },
            order: { periodEnd: 'DESC' },
          })
        : null;
    const isMondayWindow =
      delivery.windowOverride?.isMondayWindow ?? this.isMondayWindow(user.timezone!, periodKey);
    const dailyStart =
      !delivery.windowOverride &&
      !isMondayWindow &&
      previous?.periodEnd &&
      previous.periodEnd > periodStart &&
      previous.periodEnd <= periodEnd
        ? previous.periodEnd
        : periodStart;
    const history =
      type === DigestType.WEEKLY
        ? delivery.weeklyPreviewDigestIds
          ? await this.fetchPreviewHistory(delivery.weeklyPreviewDigestIds)
          : await this.fetchWeeklyHistory(user.id, periodStart, periodEnd, user.timezone!)
        : null;
    let candidates = history
      ? history.map((item) => item.analysis)
      : await this.fetchCandidates(dailyStart, periodEnd);
    if (type === DigestType.DAILY && isMondayWindow && !delivery.windowOverride) {
      const deliveredArticleIds = await this.fetchDeliveredDailyArticleIds(
        user.id,
        periodStart,
        periodEnd,
      );
      candidates = candidates.filter((candidate) => !deliveredArticleIds.has(candidate.articleId));
    }
    const weeklyDirections = new Map(
      (history ?? []).map((item) => [item.analysis.articleId, item.direction]),
    );
    const scored = await this.scoreForUser(
      user.id,
      candidates,
      type === DigestType.WEEKLY ? weeklyDirections : undefined,
    );
    const ranked = scored
      .filter((item) => type === DigestType.DAILY || item.result.eligible)
      .sort((a, b) => b.result.score - a.result.score);
    const deterministicSelected =
      type === DigestType.DAILY
        ? await this.selectDaily(ranked, config.articlesPerDirection, user.id)
        : this.selectWeekly(ranked, weeklyDirections);
    let batchSelection: Awaited<ReturnType<typeof this.assembleDigestBatch>>;
    try {
      batchSelection = await this.assembleDigestBatch(
        user,
        type,
        deterministicSelected,
        config.articlesPerDirection,
        periodStart,
        periodEnd,
        weeklyDirections,
        delivery.aiBatchOptions,
      );
    } catch (error) {
      const statistics = await this.buildStatistics(periodStart, periodEnd, 0);
      const failed = await this.digestRepo.save(
        this.digestRepo.create({
          userId: user.id,
          type,
          periodKey,
          periodStart,
          periodEnd,
          subject: '',
          intro: '',
          htmlBody: '',
          textBody: '',
          status: DigestStatus.FAILED,
          deliveryMode,
          triggeringAdministratorId: delivery.triggeringAdministratorId ?? null,
          actualRecipientEmail: delivery.actualRecipientEmail ?? null,
          sentAt: null,
          buildDebug: {
            requestedItemCount: config.articlesPerDirection * 2,
            fallbackUsed: false,
            attempts: [],
            finalWindowHours: config.periodHours,
            finalSelectedCount: 0,
            error: this.safeDigestError(error),
          },
          statisticsSnapshot: statistics,
        }),
      );
      this.logger.error('Personal digest assembly failed', error, {
        digestId: failed.id,
        userId: user.id,
        type,
        periodKey,
      });
      await this.metricsService.increment('digests_total', { outcome: 'failed', type });
      throw error;
    }
    const selected = batchSelection.items;
    const statistics = await this.buildStatistics(periodStart, periodEnd, selected.length);

    if (
      selected.length === 0 &&
      type === DigestType.DAILY &&
      deliveryMode !== DigestDeliveryMode.ADMIN_PREVIEW
    ) {
      const skipped = await this.digestRepo.save(
        this.digestRepo.create({
          userId: user.id,
          type,
          periodKey,
          periodStart,
          periodEnd,
          subject: '',
          intro: '',
          htmlBody: '',
          textBody: '',
          status: DigestStatus.SKIPPED_EMPTY,
          deliveryMode,
          triggeringAdministratorId: delivery.triggeringAdministratorId ?? null,
          actualRecipientEmail: delivery.actualRecipientEmail ?? null,
          sentAt: null,
          buildDebug: null,
          statisticsSnapshot: statistics,
        }),
      );
      await this.metricsService.increment('digests_total', { outcome: 'skipped_empty', type });
      return skipped;
    }

    if (selected.length === 0) {
      const subject = this.subjectFor(
        type,
        periodEnd,
        user.timezone!,
        undefined,
        delivery.subjectDate,
      );
      const intro =
        deliveryMode === DigestDeliveryMode.ADMIN_PREVIEW
          ? `Administrator preview: no new publications were eligible for ${type === DigestType.DAILY ? 'this day' : 'this week'}.`
          : 'No new publications were eligible for this week.';
      const htmlBody = this.emailTemplateService.renderHtml(subject, intro, [], statistics);
      const textBody = this.emailTemplateService.renderText(subject, intro, [], statistics);
      const digest = await this.digestRepo.save(
        this.digestRepo.create({
          userId: user.id,
          type,
          periodKey,
          periodStart,
          periodEnd,
          subject,
          intro,
          htmlBody,
          textBody,
          status: DigestStatus.DRAFT,
          deliveryMode,
          triggeringAdministratorId: delivery.triggeringAdministratorId ?? null,
          actualRecipientEmail: delivery.actualRecipientEmail ?? null,
          sentAt: null,
          buildDebug: null,
          statisticsSnapshot: statistics,
        }),
      );
      await this.metricsService.increment('digests_total', { outcome: 'generated', type });
      return digest;
    }

    const articleIds = selected.map((item) => item.candidate.analysis.articleId);
    const context =
      type === DigestType.DAILY
        ? PersonalArticleLinkContext.DAILY_DIGEST
        : PersonalArticleLinkContext.WEEKLY_DIGEST;
    const [linkMap, actionMap] = await Promise.all([
      this.personalArticleLinkService.findOrCreateLinksBatch(user.id, articleIds, context),
      this.permanentActionService.findOrCreateBatch(user.id, articleIds),
    ]);
    const intro = batchSelection.intro;
    const subject = this.subjectFor(type, periodEnd, user.timezone!, intro, delivery.subjectDate);
    const emailItems: DigestEmailItem[] = selected.map((item) => {
      const analysis = item.candidate.analysis;
      const direction =
        'direction' in item ? (item as { direction: DigestDirection }).direction : null;
      const trackingUrl = `${(process.env.APP_URL ?? '').replace(/\/$/, '')}/r/${linkMap.get(analysis.articleId)}`;
      const actions = actionMap.get(analysis.articleId)!;
      return {
        title: analysis.article.title,
        displayHeadline: analysis.displayHeadline ?? analysis.article.title,
        affectedTechnology: analysis.affectedTechnology,
        sourceName: analysis.article.source?.name ?? '',
        shortSummary: analysis.shortSummary ?? '',
        whyItMatters: analysis.whyItMatters ?? undefined,
        protectContent: direction === DigestDirection.PROTECT ? analysis.protectContent : null,
        trackingUrl,
        originalUrl: analysis.article.url,
        openUrl: trackingUrl,
        usefulUrl: this.permanentActionService.buildUrl(actions[PermanentArticleActionType.USEFUL]),
        notUsefulUrl: this.permanentActionService.buildUrl(
          actions[PermanentArticleActionType.NOT_USEFUL],
        ),
        saveUrl: this.permanentActionService.buildUrl(actions[PermanentArticleActionType.SAVE]),
        direction,
      };
    });
    const digest = await this.digestRepo.save(
      this.digestRepo.create({
        userId: user.id,
        type,
        periodKey,
        periodStart,
        periodEnd,
        subject,
        intro,
        htmlBody: '',
        textBody: '',
        status: DigestStatus.DRAFT,
        deliveryMode,
        triggeringAdministratorId: delivery.triggeringAdministratorId ?? null,
        actualRecipientEmail: delivery.actualRecipientEmail ?? null,
        sentAt: null,
        buildDebug: {
          requestedItemCount: config.articlesPerDirection * 2,
          fallbackUsed: false,
          attempts: [
            {
              windowHours: config.periodHours,
              candidatesFound: candidates.length,
              eligibleFound: ranked.length,
            },
          ],
          finalWindowHours: config.periodHours,
          finalSelectedCount: selected.length,
        },
        statisticsSnapshot: statistics,
      }),
    );

    await this.digestItemRepo.save(
      selected.map((item, index) => {
        const direction =
          'direction' in item ? (item as { direction: DigestDirection }).direction : null;
        return this.digestItemRepo.create({
          digestId: digest.id,
          articleId: item.candidate.analysis.articleId,
          position: index + 1,
          scoreBreakdown: item.result.breakdown,
          direction,
          // Only daily selection computes provenance; weekly items remain historically unknown.
          isCandidate: (item as { isCandidate?: boolean }).isCandidate ?? null,
          matchedTechnologyInterestIds: item.candidate.technologyIds ?? [],
          matchedInterestIds: item.candidate.interestIds ?? [],
        });
      }),
    );
    // View all opens the user-facing portal, while article/action links stay on the API origin.
    const portalUrl = (process.env.FRONT_APP_URL ?? '').replace(/\/$/, '');
    digest.htmlBody = this.emailTemplateService.renderHtml(
      subject,
      intro,
      emailItems,
      statistics,
      `${portalUrl}/radar`,
    );
    digest.textBody = this.emailTemplateService.renderText(
      subject,
      intro,
      emailItems,
      statistics,
      `${portalUrl}/radar`,
    );
    await this.digestRepo.save(digest);
    await this.metricsService.increment('digests_total', { outcome: 'generated', type });
    this.logger.info('Personal digest generated', {
      digestId: digest.id,
      userId: user.id,
      type,
      itemCount: selected.length,
    });
    return digest;
  }

  private safeDigestError(error: unknown): string {
    return String(error)
      .replace(/(?:sk|rk)-[A-Za-z0-9_.*-]+/g, '[redacted-token]')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted-token]')
      .slice(0, 500);
  }

  private subjectFor(
    type: DigestType,
    periodEnd: Date,
    timezone: string,
    intro?: string,
    subjectDate?: string,
  ): string {
    const date = (subjectDate ?? getLocalDateString(periodEnd, timezone)).replace(/-/g, '.');
    const base = `${CONFIG[type].subjectSuffix} / ${date}`;
    if (!intro) return base;

    const normalized = intro
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!normalized) return base;
    const firstSentence = normalized.match(/^.*?[.!?](?:\s|$)/)?.[0].trim() ?? normalized;
    const capped =
      firstSentence.length > 100 ? `${firstSentence.slice(0, 97).trimEnd()}…` : firstSentence;
    return `${base} ${capped}`;
  }

  private fetchCandidates(periodStart: Date, periodEnd: Date): Promise<ArticleAnalysis[]> {
    return this.analysisRepo
      .createQueryBuilder('analysis')
      .innerJoinAndSelect('analysis.article', 'article')
      .innerJoinAndSelect('article.source', 'source')
      .where('analysis.fullAnalysisAt IS NOT NULL')
      .andWhere('analysis.invalidatedAt IS NULL')
      .andWhere('article.status = :status', { status: ArticleStatus.ANALYZED })
      .andWhere('article.publishedAt >= :periodStart AND article.publishedAt < :periodEnd', {
        periodStart,
        periodEnd,
      })
      .andWhere('source.type IN (:...sourceTypes)', {
        sourceTypes: [SourceType.RSS, SourceType.ATOM, SourceType.WEB],
      })
      .andWhere('article.deletedAt IS NULL AND source.deletedAt IS NULL')
      .getMany();
  }

  private async scoreForUser(
    userId: string,
    analyses: ArticleAnalysis[],
    directions?: Map<string, DigestDirection>,
  ): Promise<PersonalDigestScoredCandidate[]> {
    if (analyses.length === 0) return [];
    const articleIds = analyses.map((analysis) => analysis.articleId);
    const [links, profile] = await Promise.all([
      this.articleTechnologyInterestRepo.find({
        where: { articleId: In(articleIds) },
        relations: { technologyInterest: true },
      }),
      this.userScoringProfileService.buildProfile(
        userId,
        analyses.map((analysis) => analysis.article.sourceId),
      ),
    ]);
    const linksByArticle = new Map<string, typeof links>();
    for (const link of links) {
      linksByArticle.set(link.articleId, [...(linksByArticle.get(link.articleId) ?? []), link]);
    }
    return analyses.map((analysis) => {
      const articleLinks = linksByArticle.get(analysis.articleId) ?? [];
      const candidate: PersonalDigestCandidate = {
        analysis,
        technologyInterestIds: articleLinks.map((link) => link.technologyInterestId),
        technologyIds: articleLinks
          .filter((link) => link.technologyInterest.kind === TechnologyInterestKind.TECHNOLOGY)
          .map((link) => link.technologyInterestId),
        interestIds: articleLinks
          .filter((link) => link.technologyInterest.kind === TechnologyInterestKind.INTEREST)
          .map((link) => link.technologyInterestId),
      };
      return {
        candidate,
        result: this.relevanceScoringService.computeScore(
          candidate,
          profile,
          directions?.get(analysis.articleId) ?? resolveDirection(analysis),
        ),
      };
    });
  }

  private async selectDaily(
    scored: PersonalDigestScoredCandidate[],
    perDirection: number,
    userId: string,
  ): Promise<
    Array<PersonalDigestScoredCandidate & { direction: DigestDirection; isCandidate: boolean }>
  > {
    const selections = await this.technologyInterestQueryService.findSelectedByUser(userId);
    const technologies = selections
      .filter((item) => item.kind === TechnologyInterestKind.TECHNOLOGY)
      .map((item) => item.name.trim().toLocaleLowerCase());
    const sourceIds = [...new Set(scored.map((item) => item.candidate.analysis.article.sourceId))];
    const scoringProfile = await this.userScoringProfileService.buildProfile(userId, sourceIds);
    const verifiedCandidates = await this.candidateRepo.find({
      where: { activatedSourceId: In(sourceIds), status: SourceCandidateStatus.VERIFIED },
    });
    const pendingPromotionSources = await this.sourceRepo.find({
      where: {
        id: In(verifiedCandidates.map((candidate) => candidate.activatedSourceId).filter(Boolean)),
        maturity: SourceMaturity.CANDIDATE,
        status: In([SourceStatus.CANDIDATE, SourceStatus.ACTIVE]),
        enabled: true,
      },
    });
    const candidateSourceIds = new Set(pendingPromotionSources.map((source) => source.id));
    const classified: Array<
      PersonalDigestScoredCandidate & {
        direction: DigestDirection;
        isCandidate: boolean;
        allowedDirections: DigestDirection[];
      }
    > = [];

    for (const item of scored) {
      const analysis = item.candidate.analysis;
      const allowedDirections = this.allowedDirections(analysis, technologies);
      if (
        allowedDirections.length === 0 ||
        analysis.contentClassification === ContentClassification.REJECTED
      )
        continue;
      const groundedProtect = Boolean(analysis.protectContent?.evidence?.length);
      const sourcePreferred = analysis.article.source?.preferredDirection as DigestDirection | null;
      const direction =
        sourcePreferred && allowedDirections.includes(sourcePreferred)
          ? sourcePreferred
          : analysis.contentClassification === ContentClassification.PROTECT
            ? DigestDirection.PROTECT
            : analysis.contentClassification === ContentClassification.BOTH && groundedProtect
              ? DigestDirection.PROTECT
              : DigestDirection.DISCOVER;
      if (!allowedDirections.includes(direction)) continue;
      const sourceIsCandidate = candidateSourceIds.has(analysis.article.sourceId);
      if (
        sourceIsCandidate &&
        !this.isCandidateQualityFit(item, direction === DigestDirection.PROTECT && groundedProtect)
      )
        continue;
      classified.push({
        ...item,
        direction,
        isCandidate: sourceIsCandidate,
        allowedDirections,
        result: this.relevanceScoringService.computeScore(
          item.candidate,
          scoringProfile,
          direction,
        ),
      });
    }

    const rankOf = (item: (typeof classified)[number]) =>
      item.result.score + Number(item.candidate.analysis.qualityScore ?? 0) * 0.1;
    const ranked = [...classified].sort((a, b) => rankOf(b) - rankOf(a));
    const selected = [DigestDirection.PROTECT, DigestDirection.DISCOVER].flatMap((direction) => {
      const section = ranked.filter((item) => item.direction === direction);
      const candidates = section.filter((item) => item.isCandidate);
      const regular = section.filter((item) => !item.isCandidate);
      // Keep every eligible input visible to the single batch model; candidate quota is model guidance only.
      return [...regular, ...candidates];
    });
    return selected.sort(
      (a, b) =>
        (a.direction === DigestDirection.DISCOVER ? 0 : 1) -
        (b.direction === DigestDirection.DISCOVER ? 0 : 1),
    );
  }

  private async assembleDigestBatch(
    user: User,
    type: DigestType,
    deterministicSelected: Array<
      PersonalDigestScoredCandidate & {
        direction: DigestDirection;
        isCandidate?: boolean;
        allowedDirections?: DigestDirection[];
      }
    >,
    perDirection: number,
    periodStart: Date,
    periodEnd: Date,
    historicalDirections: Map<string, DigestDirection>,
    aiBatchOptions?: PersonalDigestBatchOptions,
  ): Promise<{
    items: Array<
      PersonalDigestScoredCandidate & { direction: DigestDirection; isCandidate?: boolean }
    >;
    intro: string;
  }> {
    if (deterministicSelected.length === 0) return { items: [], intro: '' };
    const selections = await this.technologyInterestQueryService.findSelectedByUser(user.id);
    const technologies = selections
      .filter((item) => item.kind === TechnologyInterestKind.TECHNOLOGY)
      .map((item) => item.name.trim().toLocaleLowerCase());
    const articleIds = deterministicSelected.map((item) => item.candidate.analysis.articleId);
    const links = await this.articleTechnologyInterestRepo.find({
      where: { articleId: In(articleIds) },
      relations: { technologyInterest: true },
    });
    const linksByArticle = new Map<string, typeof links>();
    for (const link of links) {
      linksByArticle.set(link.articleId, [...(linksByArticle.get(link.articleId) ?? []), link]);
    }
    const candidates: PersonalDigestBatchCandidate[] = deterministicSelected.flatMap((item) => {
      const analysis = item.candidate.analysis;
      if (!analysis.contentClassification) return [];
      const historicalDirection = historicalDirections.get(analysis.articleId) ?? null;
      const allowed =
        type === DigestType.WEEKLY
          ? historicalDirection &&
            this.allowedDirections(analysis, technologies).includes(historicalDirection)
            ? [historicalDirection]
            : []
          : this.allowedDirections(analysis, technologies);
      if (allowed.length === 0) return [];
      const articleLinks = linksByArticle.get(analysis.articleId) ?? [];
      return [
        {
          articleId: analysis.articleId,
          isCandidate: item.isCandidate ?? false,
          sourceId: analysis.article.sourceId,
          sourceName: analysis.article.source?.name ?? '',
          title: analysis.displayHeadline ?? analysis.article.title,
          originalTitle: analysis.article.title,
          globalClassification: analysis.contentClassification,
          sourceRole: analysis.article.source?.role ?? null,
          sourceEligibleDirections: analysis.article.source?.eligibleDirections ?? null,
          affectedTechnology: analysis.affectedTechnology,
          protectSummary: analysis.protectContent?.summary ?? null,
          protectEvidence: analysis.protectContent?.evidence ?? [],
          protectActions: analysis.protectContent?.actions ?? [],
          publishedAt: analysis.article.publishedAt?.toISOString?.() ?? null,
          shortSummary: analysis.shortSummary ?? '',
          longSummary: analysis.longSummary ?? '',
          technologySignals: articleLinks
            .filter((link) => link.technologyInterest.kind === TechnologyInterestKind.TECHNOLOGY)
            .map((link) => link.technologyInterest.name),
          interestSignals: articleLinks
            .filter((link) => link.technologyInterest.kind === TechnologyInterestKind.INTEREST)
            .map((link) => link.technologyInterest.name),
          relevanceScore: analysis.relevanceScore,
          qualityScore: analysis.qualityScore,
          finalScore: analysis.finalScore,
          allowedDirections: allowed,
          historicalDirection,
        },
      ];
    });
    if (candidates.length === 0) return { items: [], intro: '' };
    const batch = await this.aiDigestService.assemblePersonalDigest(
      type,
      {
        interests: selections
          .filter((item) => item.kind === TechnologyInterestKind.INTEREST)
          .map((item) => item.name),
        technologies: selections
          .filter((item) => item.kind === TechnologyInterestKind.TECHNOLOGY)
          .map((item) => item.name),
      },
      candidates,
      { discover: perDirection, protect: perDirection },
      {
        periodStart: periodStart.toISOString(),
        periodEnd: periodEnd.toISOString(),
        timezone: user.timezone!,
      },
      aiBatchOptions,
    );
    const selectedDirections = new Map<string, DigestDirection>();
    for (const articleId of batch.discoverArticleIds)
      selectedDirections.set(articleId, DigestDirection.DISCOVER);
    for (const articleId of batch.protectArticleIds)
      selectedDirections.set(articleId, DigestDirection.PROTECT);
    const finalProfile = await this.userScoringProfileService.buildProfile(user.id, [
      ...new Set(deterministicSelected.map((item) => item.candidate.analysis.article.sourceId)),
    ]);
    const candidatesById = new Map(
      deterministicSelected.map((item) => [item.candidate.analysis.articleId, item]),
    );
    return {
      items: [...selectedDirections.entries()].map(([articleId, direction]) => {
        const item = candidatesById.get(articleId)!;
        return {
          ...item,
          direction,
          result: this.relevanceScoringService.computeScore(
            item.candidate,
            finalProfile,
            direction,
          ),
        };
      }),
      intro: batch.intro,
    };
  }

  private allowedDirections(
    analysis: ArticleAnalysis,
    selectedTechnologies: string[],
  ): DigestDirection[] {
    if (
      !analysis.contentClassification ||
      analysis.contentClassification === ContentClassification.REJECTED
    )
      return [];
    let directions =
      analysis.contentClassification === ContentClassification.PROTECT
        ? [DigestDirection.PROTECT]
        : analysis.contentClassification === ContentClassification.DISCOVER
          ? [DigestDirection.DISCOVER]
          : [DigestDirection.DISCOVER, DigestDirection.PROTECT];
    const source = analysis.article.source;
    if (
      source?.role === SourceRole.OPERATIONAL ||
      analysis.materialType === ArticleMaterialType.RELEASE_NOTES ||
      analysis.releaseData !== null
    ) {
      directions = directions.filter((direction) => direction !== DigestDirection.DISCOVER);
    }
    if (Array.isArray(source?.eligibleDirections)) {
      directions = directions.filter((direction) =>
        source.eligibleDirections.includes(direction as unknown as SourceDirection),
      );
    }
    if (directions.includes(DigestDirection.PROTECT)) {
      const exactTechnology = analysis.affectedTechnology?.trim().toLocaleLowerCase();
      if (
        !exactTechnology ||
        !selectedTechnologies.includes(exactTechnology) ||
        !analysis.protectContent?.evidence?.length
      ) {
        directions = directions.filter((direction) => direction !== DigestDirection.PROTECT);
      }
    }
    return directions;
  }

  private isCandidateQualityFit(
    item: PersonalDigestScoredCandidate,
    hasGroundedProtect: boolean,
  ): boolean {
    const analysis = item.candidate.analysis;
    const hasQualityMetadata =
      (analysis.qualityScore !== null && analysis.qualityScore !== undefined) ||
      (analysis.relevanceScore !== null && analysis.relevanceScore !== undefined) ||
      (analysis.materialType !== null && analysis.materialType !== undefined) ||
      analysis.fullAnalysisAt !== null;
    if (!hasQualityMetadata) return true;
    const qualityScore = Number(analysis.qualityScore);
    const relevanceScore = Number(analysis.relevanceScore);
    if (!Number.isFinite(qualityScore) || qualityScore < this.candidateThresholds.minQualityScore)
      return false;
    if (
      !Number.isFinite(relevanceScore) ||
      relevanceScore < this.candidateThresholds.minRelevanceScore
    )
      return false;
    return true;
  }

  private selectWeekly(
    scored: PersonalDigestScoredCandidate[],
    directions: Map<string, DigestDirection>,
  ): Array<PersonalDigestScoredCandidate & { direction: DigestDirection }> {
    const used = new Set<string>();
    const selected: Array<PersonalDigestScoredCandidate & { direction: DigestDirection }> = [];
    for (const item of scored) {
      const articleId = item.candidate.analysis.articleId;
      const direction = directions.get(articleId);
      if (
        !direction ||
        used.has(articleId) ||
        !item.candidate.analysis.fullAnalysisAt ||
        item.candidate.analysis.invalidatedAt !== null ||
        item.candidate.analysis.contentClassification === ContentClassification.REJECTED
      )
        continue;
      used.add(articleId);
      selected.push({ ...item, direction });
    }
    return selected;
  }

  private weeklyWindow(
    timezone: string,
    periodKey?: string,
  ): { periodStart: Date; periodEnd: Date } {
    const date = periodKey?.startsWith('weekly:')
      ? periodKey.slice('weekly:'.length)
      : getLocalDateString(new Date(), timezone);
    const end = new Date(zonedStartOfDayUTC(date, timezone).getTime() + 14 * 3_600_000);
    const startDate = addDaysToDateString(date, -7);
    const start = new Date(zonedStartOfDayUTC(startDate, timezone).getTime() + 14 * 3_600_000);
    return { periodStart: start, periodEnd: end };
  }

  private dailyWindow(
    timezone: string,
    periodKey: string | undefined,
    periodHours: number,
  ): { periodStart: Date; periodEnd: Date } {
    const end = new Date();
    const date = periodKey?.startsWith('daily:')
      ? periodKey.slice('daily:'.length)
      : getLocalDateString(end, timezone);
    if (this.isMondayWindow(timezone, periodKey, date)) {
      return {
        periodStart: zonedStartOfDayUTC(addDaysToDateString(date, -2), timezone),
        periodEnd: end,
      };
    }
    return {
      periodStart: new Date(end.getTime() - periodHours * 3_600_000),
      periodEnd: end,
    };
  }

  private isMondayWindow(timezone: string, periodKey?: string, date?: string): boolean {
    const localDate =
      date ??
      (periodKey?.startsWith('daily:') ? periodKey.slice('daily:'.length) : undefined) ??
      getLocalDateString(new Date(), timezone);
    return getLocalTimeParts(zonedStartOfDayUTC(localDate, timezone), timezone).weekday === 'Mon';
  }

  private isWeekdayScheduledDailyFact(periodKey: string, timezone: string): boolean {
    const match = DAILY_PERIOD_KEY_PATTERN.exec(periodKey);
    if (!match || !isValidCalendarDate(match[1], match[2], match[3])) return false;
    const date = periodKey.slice('daily:'.length);
    return new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']).has(
      getLocalTimeParts(zonedStartOfDayUTC(date, timezone), timezone).weekday,
    );
  }

  private async fetchDeliveredDailyArticleIds(
    userId: string,
    periodStart: Date,
    periodEnd: Date,
  ): Promise<Set<string>> {
    const facts = await this.deliveryFactRepo.find({
      where: {
        userId,
        type: DigestType.DAILY,
        firstSucceededAt: And(MoreThanOrEqual(periodStart), LessThan(periodEnd)),
      },
    });
    if (facts.length === 0) return new Set();
    const items = await this.digestItemRepo.find({
      where: { digestId: In(facts.map((fact) => fact.digestId)) },
    });
    return new Set(items.map((item) => item.articleId));
  }

  private async fetchWeeklyHistory(
    userId: string,
    periodStart: Date,
    periodEnd: Date,
    timezone: string,
  ): Promise<Array<{ analysis: ArticleAnalysis; direction: DigestDirection }>> {
    const facts = (
      await this.deliveryFactRepo.find({
        where: {
          userId,
          type: DigestType.DAILY,
          firstSucceededAt: And(MoreThanOrEqual(periodStart), LessThan(periodEnd)),
        },
        order: { firstSucceededAt: 'ASC', id: 'ASC' },
      })
    )
      .filter((fact) => this.isWeekdayScheduledDailyFact(fact.periodKey, timezone))
      .sort((a, b) => {
        const byTime = a.firstSucceededAt.getTime() - b.firstSucceededAt.getTime();
        return byTime || a.id.localeCompare(b.id);
      });
    if (facts.length === 0) return [];
    const items = await this.digestItemRepo.find({
      where: { digestId: In(facts.map((fact) => fact.digestId)) },
      order: { position: 'ASC', id: 'ASC' },
    });
    const itemsByDigestId = new Map<string, DigestItem[]>();
    for (const item of items) {
      const digestItems = itemsByDigestId.get(item.digestId) ?? [];
      digestItems.push(item);
      itemsByDigestId.set(item.digestId, digestItems);
    }
    const articleIds: string[] = [];
    const directionByArticle = new Map<string, DigestDirection>();
    for (const fact of facts) {
      for (const item of itemsByDigestId.get(fact.digestId) ?? []) {
        if (directionByArticle.has(item.articleId) || !item.direction) continue;
        articleIds.push(item.articleId);
        directionByArticle.set(item.articleId, item.direction);
      }
    }
    if (articleIds.length === 0) return [];
    const analyses = await this.analysisRepo.find({
      where: { articleId: In(articleIds) },
      relations: { article: { source: true } },
    });
    const analysisByArticle = new Map(analyses.map((analysis) => [analysis.articleId, analysis]));
    return articleIds
      .map((articleId) => ({
        analysis: analysisByArticle.get(articleId),
        direction: directionByArticle.get(articleId),
      }))
      .filter((item): item is { analysis: ArticleAnalysis; direction: DigestDirection } =>
        Boolean(item.analysis && item.direction && this.isLiveAnalysis(item.analysis)),
      );
  }

  private async fetchPreviewHistory(
    digestIds: string[],
  ): Promise<Array<{ analysis: ArticleAnalysis; direction: DigestDirection }>> {
    if (digestIds.length === 0) return [];
    const items = await this.digestItemRepo.find({
      where: { digestId: In(digestIds) },
      order: { position: 'ASC', id: 'ASC' },
    });
    const itemsByDigestId = new Map<string, DigestItem[]>();
    for (const item of items) {
      const digestItems = itemsByDigestId.get(item.digestId) ?? [];
      digestItems.push(item);
      itemsByDigestId.set(item.digestId, digestItems);
    }
    const articleIds: string[] = [];
    const directionByArticle = new Map<string, DigestDirection>();
    for (const digestId of digestIds) {
      for (const item of itemsByDigestId.get(digestId) ?? []) {
        if (directionByArticle.has(item.articleId) || !item.direction) continue;
        articleIds.push(item.articleId);
        directionByArticle.set(item.articleId, item.direction);
      }
    }
    if (articleIds.length === 0) return [];
    const analyses = await this.analysisRepo.find({
      where: { articleId: In(articleIds) },
      relations: { article: { source: true } },
    });
    const analysisByArticle = new Map(analyses.map((analysis) => [analysis.articleId, analysis]));
    return articleIds
      .map((articleId) => ({
        analysis: analysisByArticle.get(articleId),
        direction: directionByArticle.get(articleId),
      }))
      .filter((item): item is { analysis: ArticleAnalysis; direction: DigestDirection } =>
        Boolean(item.analysis && item.direction && this.isLiveAnalysis(item.analysis)),
      );
  }

  private isLiveAnalysis(analysis: ArticleAnalysis): boolean {
    return (
      Boolean(analysis.fullAnalysisAt) &&
      analysis.invalidatedAt === null &&
      analysis.contentClassification !== ContentClassification.REJECTED &&
      analysis.article?.status === ArticleStatus.ANALYZED &&
      analysis.article.deletedAt === null &&
      analysis.article.source?.deletedAt === null
    );
  }

  private async buildStatistics(
    periodStart: Date,
    periodEnd: Date,
    included: number,
  ): Promise<DigestStats> {
    const sourceCountQuery = this.ingestionAttemptRepo
      .createQueryBuilder('attempt')
      .select('COUNT(DISTINCT attempt.sourceId)', 'sources')
      .where('attempt.startedAt BETWEEN :periodStart AND :periodEnd', { periodStart, periodEnd });
    const [
      sourceCount,
      publicationsProcessed,
      analyzedInWindow,
      fullyAnalyzed,
      totalArticlesInDb,
      feedSourcesActive,
      webSourcesActive,
      degradedSources,
      disabledSources,
      candidateSources,
      sourceCandidatesPending,
    ] = await Promise.all([
      sourceCountQuery.getRawOne<{ sources: string }>(),
      this.articleRepo.count({ where: { contentFetchedAt: Between(periodStart, periodEnd) } }),
      this.analysisRepo.count({ where: { fullAnalysisAt: Between(periodStart, periodEnd) } }),
      this.analysisRepo.count({ where: { fullAnalysisAt: Between(periodStart, periodEnd) } }),
      this.articleRepo.count(),
      this.sourceRepo.count({
        where: {
          status: SourceStatus.ACTIVE,
          type: In([SourceType.RSS, SourceType.ATOM]),
        },
      }),
      this.sourceRepo.count({ where: { status: SourceStatus.ACTIVE, type: SourceType.WEB } }),
      this.sourceRepo.count({ where: { status: SourceStatus.DEGRADED } }),
      this.sourceRepo.count({ where: { status: SourceStatus.DISABLED } }),
      this.countCandidateSourcesAwaitingPromotion(),
      this.candidateRepo.count({ where: { status: SourceCandidateStatus.PENDING } }),
    ]);
    return {
      windowHours: Math.round((periodEnd.getTime() - periodStart.getTime()) / 3_600_000),
      articlesIngested: publicationsProcessed,
      articlesPassedPreanalysis: analyzedInWindow,
      articlesAnalyzed: fullyAnalyzed,
      totalArticlesInDb,
      totalSourcesActive: feedSourcesActive + webSourcesActive,
      feedSourcesActive,
      webSourcesActive,
      sourceCandidatesPending,
      sourcesProcessed: Number(sourceCount?.sources ?? 0),
      publicationsProcessed,
      publicationsIncluded: included,
      degradedSources,
      disabledSources,
      candidateSources,
    };
  }

  private async countCandidateSourcesAwaitingPromotion(): Promise<number> {
    const queryBuilder = (
      this.candidateRepo as Repository<SourceCandidate> & { createQueryBuilder?: Function }
    ).createQueryBuilder;
    if (typeof queryBuilder !== 'function') {
      return this.sourceRepo.count({ where: { maturity: 'candidate' as never } });
    }
    const row = await this.candidateRepo
      .createQueryBuilder('candidate')
      .innerJoin(Source, 'source', 'source.id = candidate."activatedSourceId"')
      .where('candidate.status = :status', { status: SourceCandidateStatus.VERIFIED })
      .andWhere('source.maturity = :maturity', { maturity: 'candidate' })
      .andWhere('source."deletedAt" IS NULL')
      .select('COUNT(DISTINCT source.id)', 'count')
      .getRawOne<{ count: string }>();
    return Number(row?.count ?? 0);
  }
}
