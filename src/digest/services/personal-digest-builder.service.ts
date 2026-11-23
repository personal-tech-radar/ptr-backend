import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { And, Between, In, LessThan, MoreThanOrEqual, Repository } from 'typeorm';
import { ArticleAnalysis } from '../../ai-analysis/entities/article-analysis.entity';
import { ArticleStream } from '../../ai-analysis/entities/article-stream.entity';
import { ArticleTechnologyInterest } from '../../ai-analysis/entities/article-technology-interest.entity';
import { Article, ArticleStatus } from '../../articles/entities/article.entity';
import { LoggingService } from '../../common/logging/logging.service';
import { MetricsService } from '../../common/metrics/metrics.service';
import {
  addDaysToDateString,
  getLocalDateString,
  zonedStartOfDayUTC,
} from '../../common/util/timezone.util';
import { RelevanceScoringService } from '../../scoring/services/relevance-scoring.service';
import { UserScoringProfileService } from '../../scoring/services/user-scoring-profile.service';
import {
  SourceCandidate,
  SourceCandidateStatus,
} from '../../sources/entities/source-candidate.entity';
import { SourceIngestionAttempt } from '../../sources/entities/source-ingestion-attempt.entity';
import { Source, SourceStatus, SourceType } from '../../sources/entities/source.entity';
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
import { DigestStreamPage } from '../entities/digest-stream-page.entity';
import { Digest, DigestDeliveryMode, DigestStatus, DigestType } from '../entities/digest.entity';
import { DigestDeliveryFact } from '../entities/digest-delivery-fact.entity';
import { AiDigestService } from './ai-digest.service';
import {
  DigestEmailItem,
  DigestEmailStreamLink,
  EmailTemplateService,
} from './email-template.service';

const CONFIG: Record<DigestType, PersonalDigestConfig> = {
  [DigestType.DAILY]: { periodHours: 24, articlesPerStream: 3, subjectSuffix: 'Daily Brief' },
  [DigestType.WEEKLY]: { periodHours: 168, articlesPerStream: 6, subjectSuffix: 'Weekly Brief' },
};

@Injectable()
export class PersonalDigestBuilderService {
  private readonly logger = new LoggingService(PersonalDigestBuilderService.name);

  constructor(
    @InjectRepository(ArticleAnalysis) private readonly analysisRepo: Repository<ArticleAnalysis>,
    @InjectRepository(ArticleStream) private readonly articleStreamRepo: Repository<ArticleStream>,
    @InjectRepository(ArticleTechnologyInterest)
    private readonly articleTechnologyInterestRepo: Repository<ArticleTechnologyInterest>,
    @InjectRepository(Article) private readonly articleRepo: Repository<Article>,
    @InjectRepository(Source) private readonly sourceRepo: Repository<Source>,
    @InjectRepository(SourceCandidate) private readonly candidateRepo: Repository<SourceCandidate>,
    @InjectRepository(SourceIngestionAttempt)
    private readonly ingestionAttemptRepo: Repository<SourceIngestionAttempt>,
    @InjectRepository(Digest) private readonly digestRepo: Repository<Digest>,
    @InjectRepository(DigestItem) private readonly digestItemRepo: Repository<DigestItem>,
    @InjectRepository(DigestStreamPage)
    private readonly streamPageRepo: Repository<DigestStreamPage>,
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
    } = {},
  ): Promise<Digest> {
    const deliveryMode = delivery.mode ?? DigestDeliveryMode.SCHEDULED;
    const periodKey =
      requestedPeriodKey ?? `${type}:${getLocalDateString(new Date(), user.timezone!)}`;
    const existing = await this.digestRepo.findOne({ where: { userId: user.id, type, periodKey } });
    if (existing) return existing;

    const config = CONFIG[type];
    const { periodStart, periodEnd } =
      type === DigestType.WEEKLY
        ? this.weeklyWindow(user.timezone!, periodKey)
        : (() => {
            const end = new Date();
            const capStart = new Date(end.getTime() - config.periodHours * 3_600_000);
            return { periodStart: capStart, periodEnd: end };
          })();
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
    const dailyStart =
      previous?.sentAt && previous.sentAt > periodStart ? previous.sentAt : periodStart;
    const history =
      type === DigestType.WEEKLY
        ? await this.fetchWeeklyHistory(user.id, periodStart, periodEnd)
        : null;
    const candidates = history
      ? history.map((item) => item.analysis)
      : await this.fetchCandidates(dailyStart, periodEnd);
    const scored = (await this.scoreForUser(user.id, candidates, type === DigestType.DAILY))
      .filter((item) => item.result.eligible)
      .sort((a, b) => b.result.score - a.result.score);
    const weeklyDirections = new Map(
      (history ?? []).map((item) => [item.analysis.articleId, item.direction]),
    );
    const selected =
      type === DigestType.DAILY
        ? await this.selectDaily(scored, config.articlesPerStream, user.id)
        : this.selectWeekly(scored, weeklyDirections, config.articlesPerStream);
    const statistics = await this.buildStatistics(periodStart, periodEnd, selected.length);

    if (selected.length === 0 && type === DigestType.DAILY) {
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
      const subject = `Personal Tech Radar — ${config.subjectSuffix} — ${getLocalDateString(periodEnd, user.timezone!)}`;
      const intro = 'No new publications were eligible for this week.';
      const digest = await this.digestRepo.save(
        this.digestRepo.create({
          userId: user.id,
          type,
          periodKey,
          periodStart,
          periodEnd,
          subject,
          intro,
          htmlBody: `<h1>${subject}</h1><p>${intro}</p>`,
          textBody: `${subject}\n\n${intro}`,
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
    const subject = `Personal Tech Radar — ${config.subjectSuffix} — ${getLocalDateString(periodEnd, user.timezone!)}`;
    const intro = await this.aiDigestService.generateIntro(
      type,
      selected.map((item) => item.candidate.analysis),
    );
    const emailItems: DigestEmailItem[] = selected.map((item, index) => {
      const analysis = item.candidate.analysis;
      const direction =
        'direction' in item ? (item as { direction: DigestDirection }).direction : null;
      const trackingUrl = `${(process.env.APP_URL ?? '').replace(/\/$/, '')}/r/${linkMap.get(analysis.articleId)}`;
      const actions = actionMap.get(analysis.articleId)!;
      return {
        position: index + 1,
        title: analysis.article.title,
        sourceName: analysis.article.source?.name ?? '',
        shortSummary: analysis.shortSummary ?? '',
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
          requestedItemCount: config.articlesPerStream * 5,
          fallbackUsed: false,
          attempts: [
            {
              windowHours: config.periodHours,
              candidatesFound: candidates.length,
              eligibleFound: scored.length,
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
    const streamIds = [
      ...new Set(selected.map((item) => item.candidate.analysis.mainStreamId).filter(Boolean)),
    ] as string[];
    const streamPages = await this.streamPageRepo.save(
      streamIds.map((streamId) => this.streamPageRepo.create({ digestId: digest.id, streamId })),
    );
    const streamById = new Map(
      selected
        .map((item) => item.candidate.analysis.mainStream)
        .filter((stream) => stream !== null)
        .map((stream) => [stream.id, stream]),
    );
    const appUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
    const streamLinks: DigestEmailStreamLink[] = streamPages.map((page) => ({
      name: streamById.get(page.streamId)?.name ?? page.streamId,
      url: `${appUrl}/digest-stream/${page.id}`,
    }));
    digest.htmlBody = this.emailTemplateService.renderHtml(
      subject,
      intro,
      emailItems,
      statistics,
      streamLinks,
      `${appUrl}/radar`,
    );
    digest.textBody = this.emailTemplateService.renderText(
      subject,
      intro,
      emailItems,
      statistics,
      streamLinks,
      `${appUrl}/radar`,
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

  private fetchCandidates(periodStart: Date, periodEnd: Date): Promise<ArticleAnalysis[]> {
    return this.analysisRepo
      .createQueryBuilder('analysis')
      .innerJoinAndSelect('analysis.article', 'article')
      .innerJoinAndSelect('article.source', 'source')
      .leftJoinAndSelect('analysis.mainStream', 'mainStream')
      .where('analysis.fullAnalysisAt IS NOT NULL')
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
    ignoreStreamMismatch = false,
  ): Promise<PersonalDigestScoredCandidate[]> {
    if (analyses.length === 0) return [];
    const articleIds = analyses.map((analysis) => analysis.articleId);
    const [streams, links, profile] = await Promise.all([
      this.articleStreamRepo.find({ where: { articleId: In(articleIds) } }),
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
        streamIds: streams
          .filter((stream) => stream.articleId === analysis.articleId)
          .map((stream) => stream.streamId),
      };
      return {
        candidate,
        result: this.relevanceScoringService.computeScore(candidate, profile, undefined, {
          ignoreStreamMismatch,
        }),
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
    const activeCandidates = await this.candidateRepo.find({
      where: { activatedSourceId: In(sourceIds), status: SourceCandidateStatus.ACTIVE },
    });
    const candidateSourceIds = new Set(
      activeCandidates.map((candidate) => candidate.activatedSourceId).filter(Boolean),
    );
    const classified: Array<
      PersonalDigestScoredCandidate & { direction: DigestDirection; isCandidate: boolean }
    > = [];
    for (const item of scored) {
      const direction = await this.aiDigestService.classifyDirection(
        item.candidate.analysis,
        interests,
        technologies,
      );
      classified.push({
        ...item,
        direction,
        isCandidate: candidateSourceIds.has(item.candidate.analysis.article.sourceId),
      });
    }
    const selected: Array<
      PersonalDigestScoredCandidate & { direction: DigestDirection; isCandidate: boolean }
    > = [];
    const counts = new Map<DigestDirection, number>();
    const used = new Set<string>();
    const add = (item: (typeof classified)[number]) => {
      const count = counts.get(item.direction) ?? 0;
      if (
        used.has(item.candidate.analysis.articleId) ||
        count >= perDirection ||
        selected.length >= perDirection * 2
      ) {
        return false;
      }
      used.add(item.candidate.analysis.articleId);
      counts.set(item.direction, count + 1);
      selected.push(item);
      return true;
    };
    let reserved = 0;
    for (const item of classified) {
      if (!item.isCandidate || reserved >= 2) continue;
      if (add(item)) reserved++;
    }
    for (const item of classified) add(item);
    return selected.map((item) => {
      return item;
    });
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
      relations: { article: { source: true }, mainStream: true },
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
    };
  }
}
