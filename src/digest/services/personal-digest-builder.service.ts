import { Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { And, Between, In, LessThan, MoreThanOrEqual, Repository } from 'typeorm';
import { ArticleAnalysis } from '../../ai-analysis/entities/article-analysis.entity';
import { ArticleTechnologyInterest } from '../../ai-analysis/entities/article-technology-interest.entity';
import { Article, ArticleStatus } from '../../articles/entities/article.entity';
import { ArticleMaterialType } from '../../ai-analysis/entities/article-analysis.entity';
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
import { UserArticleDirection } from '../entities/user-article-direction.entity';
import {
  AiDigestService,
  DigestDirectionClassification,
  ProtectBatchCandidate,
} from './ai-digest.service';
import { DigestEmailItem, EmailTemplateService } from './email-template.service';
import { isRoutineRelease } from '../../ai-analysis/utils/is-routine-release.util';
import { getDigestCandidateThresholds } from '../digest-config';

const CONFIG: Record<DigestType, PersonalDigestConfig> = {
  [DigestType.DAILY]: { periodHours: 24, articlesPerDirection: 3, subjectSuffix: 'Daily Digest' },
  [DigestType.WEEKLY]: {
    periodHours: 168,
    articlesPerDirection: 6,
    subjectSuffix: 'Weekly Digest',
  },
};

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
    @Optional()
    @InjectRepository(UserArticleDirection)
    private readonly directionRepo?: Repository<UserArticleDirection>,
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
            order: { sentAt: 'DESC' },
          })
        : null;
    const isMondayWindow =
      delivery.windowOverride?.isMondayWindow ?? this.isMondayWindow(user.timezone!, periodKey);
    const dailyStart =
      !delivery.windowOverride &&
      !isMondayWindow &&
      previous?.sentAt &&
      previous.sentAt > periodStart
        ? previous.sentAt
        : periodStart;
    const history =
      type === DigestType.WEEKLY
        ? delivery.weeklyPreviewDigestIds
          ? await this.fetchPreviewHistory(delivery.weeklyPreviewDigestIds)
          : await this.fetchWeeklyHistory(user.id, periodStart, periodEnd)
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
    const ranked = (
      await this.scoreForUser(
        user.id,
        candidates,
        type === DigestType.WEEKLY ? weeklyDirections : undefined,
      )
    )
      .filter((item) => item.result.eligible)
      .sort((a, b) => b.result.score - a.result.score);
    const selected =
      type === DigestType.DAILY
        ? await this.selectDaily(ranked, config.articlesPerDirection, user.id)
        : this.selectWeekly(ranked, weeklyDirections, config.articlesPerDirection);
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
    const intro = await this.aiDigestService.generateIntro(
      type,
      selected.map((item) => item.candidate.analysis),
    );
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
      .andWhere(
        `NOT ((COALESCE(article."contentExtractionConfig"->>'method', '') IN ('opengraph', 'json_ld')) AND COALESCE(length(article."rawContent"), 0) < 240)`,
      )
      .andWhere('analysis.preScreenIsRelevant = true')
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
    return analyses.map((analysis) => {
      const articleLinks = links.filter((link) => link.articleId === analysis.articleId);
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
    const interests = selections
      .filter((item) => item.kind === TechnologyInterestKind.INTEREST)
      .map((item) => item.name);
    const technologies = selections
      .filter((item) => item.kind === TechnologyInterestKind.TECHNOLOGY)
      .map((item) => item.name);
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
        classification: DigestDirectionClassification;
      }
    > = [];
    for (const item of scored) {
      const existing = this.directionRepo
        ? await this.directionRepo.findOne({
            where: { userId, articleId: item.candidate.analysis.articleId },
          })
        : null;
      const rawClassification = await this.aiDigestService.classifyDirection(
        item.candidate.analysis,
        interests,
        technologies,
      );
      if (!rawClassification) continue;
      const classification = this.normalizeClassification(rawClassification);
      const isReleaseArticle =
        item.candidate.analysis.materialType === ArticleMaterialType.RELEASE_NOTES ||
        item.candidate.analysis.releaseData != null;
      // Release Protect entries must use the persisted, source-grounded Protect analysis. A
      // classifier excerpt alone must not admit a generic changelog into the section.
      if (
        isReleaseArticle &&
        classification.protectFit &&
        (!item.candidate.analysis.protectContent?.evidence?.length ||
          item.candidate.analysis.protectContent.evidence.some((excerpt) => !excerpt.trim()))
      ) {
        classification.protectFit = false;
        classification.protectEvidence = [];
        if (classification.preferredDirection === DigestDirection.PROTECT) {
          classification.preferredDirection = classification.discoverFit
            ? DigestDirection.DISCOVER
            : null;
        }
      }
      // Let the classifier inspect releases inside the window. Routine releases remain excluded
      // unless classification supplies grounded Protect evidence for a consequential change.
      if (
        isRoutineRelease(item.candidate.analysis) &&
        !(classification.protectFit && classification.protectEvidence.length > 0)
      ) {
        continue;
      }
      const source = item.candidate.analysis.article.source;
      const eligible = (direction: DigestDirection): boolean => {
        // Operational sources and release-only material are Protect-only, regardless of any
        // stale or permissive eligibleDirections value persisted on the source row.
        if (
          direction === DigestDirection.DISCOVER &&
          (source?.role === SourceRole.OPERATIONAL ||
            item.candidate.analysis.materialType === ArticleMaterialType.RELEASE_NOTES ||
            item.candidate.analysis.releaseData != null)
        ) {
          return false;
        }
        const configured = source?.eligibleDirections;
        if (Array.isArray(configured) && configured.length > 0) {
          return configured.includes(direction as unknown as SourceDirection);
        }
        if (source?.role === SourceRole.OPERATIONAL) return direction === DigestDirection.PROTECT;
        return true;
      };
      const sourcePreferred = source?.preferredDirection
        ? (source.preferredDirection as unknown as DigestDirection)
        : null;
      // Only a tech-specific Protect result is subject to the exact selected-technology gate.
      // Null means the article is interest-scoped or generic; it must not be forced through a
      // technology comparison and remains eligible when the classifier supplies grounded evidence.
      const selectedTechnology =
        item.candidate.analysis.affectedTechnology == null ||
        technologies.some(
          (technology) =>
            technology.trim().toLocaleLowerCase() ===
            item.candidate.analysis.affectedTechnology!.trim().toLocaleLowerCase(),
        );
      const protectAllowed =
        (sourcePreferred !== DigestDirection.PROTECT ||
          classification.protectEvidence.length > 0) &&
        selectedTechnology;
      if (
        (!classification.discoverFit || !eligible(DigestDirection.DISCOVER)) &&
        (!classification.protectFit || !eligible(DigestDirection.PROTECT) || !protectAllowed)
      )
        continue;
      const preferred = sourcePreferred ?? classification.preferredDirection;
      const direction =
        preferred &&
        this.fitsDirection(classification, preferred) &&
        eligible(preferred) &&
        !(
          sourcePreferred === DigestDirection.PROTECT && classification.protectEvidence.length === 0
        )
          ? preferred
          : existing?.direction &&
              this.fitsDirection(classification, existing.direction) &&
              eligible(existing.direction)
            ? existing.direction
            : classification.protectFit && eligible(DigestDirection.PROTECT) && protectAllowed
              ? DigestDirection.PROTECT
              : classification.discoverFit && eligible(DigestDirection.DISCOVER)
                ? DigestDirection.DISCOVER
                : null;
      if (!direction) continue;
      if (this.directionRepo && (!existing || existing.direction !== direction)) {
        await this.directionRepo.save(
          existing
            ? { ...existing, direction }
            : this.directionRepo.create({
                userId,
                articleId: item.candidate.analysis.articleId,
                direction,
              }),
        );
      }
      const sourceIsCandidate = candidateSourceIds.has(item.candidate.analysis.article.sourceId);
      if (
        sourceIsCandidate &&
        !this.isCandidateQualityFit(
          item,
          direction === DigestDirection.PROTECT &&
            classification.protectFit &&
            classification.protectEvidence.length > 0,
        )
      )
        continue;
      classified.push({
        ...item,
        direction,
        result: this.relevanceScoringService.computeScore(
          item.candidate,
          scoringProfile,
          direction,
        ),
        isCandidate: sourceIsCandidate,
        classification,
      });
    }
    const protectCandidates = classified
      .filter(
        (item) =>
          item.classification.protectFit &&
          item.classification.protectEvidence.length > 0 &&
          item.direction === DigestDirection.PROTECT,
      )
      .map<ProtectBatchCandidate>((item) => ({
        articleId: item.candidate.analysis.articleId,
        sourceId: item.candidate.analysis.article.sourceId,
        publishedAt: item.candidate.analysis.article.publishedAt,
        title: item.candidate.analysis.article.title,
        affectedTechnology: item.candidate.analysis.affectedTechnology,
        securityData: item.candidate.analysis.securityData,
        isRelease:
          item.candidate.analysis.materialType === ArticleMaterialType.RELEASE_NOTES ||
          item.candidate.analysis.releaseData != null,
        protectEvidence: item.candidate.analysis.protectContent?.evidence ?? [],
        protectActions: item.candidate.analysis.protectContent?.actions ?? [],
        summary:
          item.candidate.analysis.longSummary ??
          item.candidate.analysis.shortSummary ??
          item.candidate.analysis.article.summaryFromFeed ??
          '',
        sourceRole: item.candidate.analysis.article.source?.role ?? 'unknown',
        classificationEvidence: item.classification.protectEvidence,
        relevanceScore: item.result.score,
      }));
    const protectSelection = this.aiDigestService.selectProtectBatch
      ? await this.aiDigestService.selectProtectBatch(protectCandidates, perDirection)
      : { articleIds: protectCandidates.map((candidate) => candidate.articleId), reasons: {} };
    const selectedProtectIds = new Set(protectSelection.articleIds);
    const selected: Array<
      PersonalDigestScoredCandidate & {
        direction: DigestDirection;
        isCandidate: boolean;
        classification: DigestDirectionClassification;
      }
    > = [];
    const counts = new Map<DigestDirection, number>();
    const used = new Set<string>();
    const add = (item: (typeof classified)[number]) => {
      const count = counts.get(item.direction) ?? 0;
      const directionLimit = perDirection;
      if (
        used.has(item.candidate.analysis.articleId) ||
        count >= directionLimit ||
        selected.length >= perDirection * 2
      ) {
        return false;
      }
      used.add(item.candidate.analysis.articleId);
      counts.set(item.direction, count + 1);
      selected.push(item);
      return true;
    };
    const ranked = [...classified].sort(
      (a, b) =>
        b.result.score +
        Number(b.candidate.analysis.qualityScore ?? 0) * 0.1 -
        (a.result.score + Number(a.candidate.analysis.qualityScore ?? 0) * 0.1),
    );
    const rankOf = (item: (typeof classified)[number]) =>
      item.result.score + Number(item.candidate.analysis.qualityScore ?? 0) * 0.1;
    const reserved = new Map<DigestDirection, number>();
    const allocateSection = (direction: DigestDirection) => {
      for (const item of ranked) {
        if (item.direction !== direction) continue;
        if (
          direction === DigestDirection.PROTECT &&
          protectCandidates.length > 0 &&
          !selectedProtectIds.has(item.candidate.analysis.articleId)
        ) {
          continue;
        }
        if (!item.isCandidate) {
          add(item);
          continue;
        }
        if ((reserved.get(direction) ?? 0) >= 2) continue;
        if (add(item)) {
          reserved.set(direction, (reserved.get(direction) ?? 0) + 1);
          continue;
        }
        // A candidate may replace a similarly ranked item in its own section, but never a
        // materially stronger fit. Protect is allocated first so Discover cannot crowd it out.
        const replaceIndex = selected.reduce<number | null>((weakestIndex, selectedItem, index) => {
          if (selectedItem.direction !== item.direction) return weakestIndex;
          if (weakestIndex === null) return index;
          return rankOf(selectedItem) < rankOf(selected[weakestIndex]) ? index : weakestIndex;
        }, null);
        if (replaceIndex !== null && rankOf(item) + 5 >= rankOf(selected[replaceIndex])) {
          const replaced = selected[replaceIndex];
          used.delete(replaced.candidate.analysis.articleId);
          selected[replaceIndex] = item;
          used.add(item.candidate.analysis.articleId);
          reserved.set(direction, (reserved.get(direction) ?? 0) + 1);
        }
      }
    };
    allocateSection(DigestDirection.PROTECT);
    allocateSection(DigestDirection.DISCOVER);
    return selected.sort(
      (a, b) =>
        (a.direction === DigestDirection.DISCOVER ? 0 : 1) -
        (b.direction === DigestDirection.DISCOVER ? 0 : 1),
    );
  }

  private normalizeClassification(
    value: DigestDirectionClassification | DigestDirection,
  ): DigestDirectionClassification {
    if (value === DigestDirection.DISCOVER) {
      return {
        discoverFit: true,
        protectFit: false,
        protectEvidence: [],
        preferredDirection: value,
      };
    }
    if (value === DigestDirection.PROTECT) {
      return {
        discoverFit: false,
        protectFit: true,
        protectEvidence: [],
        preferredDirection: value,
      };
    }
    return {
      discoverFit: value.discoverFit === true,
      protectFit: value.protectFit === true,
      protectEvidence: Array.isArray(value.protectEvidence) ? value.protectEvidence : [],
      preferredDirection:
        value.preferredDirection === DigestDirection.DISCOVER ||
        value.preferredDirection === DigestDirection.PROTECT
          ? value.preferredDirection
          : null,
    };
  }

  private fitsDirection(
    classification: DigestDirectionClassification,
    direction: DigestDirection,
  ): boolean {
    return direction === DigestDirection.DISCOVER
      ? classification.discoverFit
      : classification.protectFit;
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
      analysis.shouldIncludeInDailyDigest !== undefined;
    if (!hasQualityMetadata) return true;
    if (analysis.materialType === ArticleMaterialType.OPINION) return false;
    if (analysis.shouldIncludeInDailyDigest === false && !hasGroundedProtect) return false;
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
    limit: number,
  ): Array<PersonalDigestScoredCandidate & { direction: DigestDirection }> {
    const counts = new Map<DigestDirection, number>();
    const used = new Set<string>();
    const selected: Array<PersonalDigestScoredCandidate & { direction: DigestDirection }> = [];
    for (const item of scored) {
      const articleId = item.candidate.analysis.articleId;
      const direction = directions.get(articleId);
      if (!direction || used.has(articleId) || (counts.get(direction) ?? 0) >= limit) continue;
      used.add(articleId);
      counts.set(direction, (counts.get(direction) ?? 0) + 1);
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
    ).sort((a, b) => {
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
        Boolean(item.analysis && item.direction),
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
        Boolean(item.analysis && item.direction),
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
      preAnalyzed,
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
      this.analysisRepo.count({ where: { preScreenAt: Between(periodStart, periodEnd) } }),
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
      articlesPassedPreanalysis: preAnalyzed,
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
