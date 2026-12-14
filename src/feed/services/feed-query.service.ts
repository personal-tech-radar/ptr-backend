import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { ArticleAnalysis } from '../../ai-analysis/entities/article-analysis.entity';
import { safeDisplayHeadline } from '../../ai-analysis/utils/display-headline.util';
import { ArticleTechnologyInterest } from '../../ai-analysis/entities/article-technology-interest.entity';
import { ArticleStatus } from '../../articles/entities/article.entity';
import { LoggingService } from '../../common/logging/logging.service';
import {
  addDaysToDateString,
  getLocalDateString,
  zonedEndOfDayExclusiveUTC,
  zonedStartOfDayUTC,
} from '../../common/util/timezone.util';
import { RelevanceScoringService } from '../../scoring/services/relevance-scoring.service';
import { UserScoringProfileService } from '../../scoring/services/user-scoring-profile.service';
import { Source, SourceDirection, SourceRole } from '../../sources/entities/source.entity';
import { ArticleMaterialType } from '../../ai-analysis/entities/article-analysis.entity';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { TechnologyInterestQueryService } from '../../taxonomy/services/technology-interest-query.service';
import { PersonalArticleLinkContext } from '../../user-actions/entities/personal-article-link.entity';
import { SavedArticle } from '../../user-actions/entities/saved-article.entity';
import { PersonalArticleLinkService } from '../../user-actions/services/personal-article-link.service';
import { UserQueryService } from '../../users/services/user-query.service';
import { FeedArticleItemDto } from '../dto/feed-article-item.dto';
import { FeedDayGroupDto } from '../dto/feed-day-group.dto';
import { FeedResponseDto } from '../dto/feed-response.dto';
import { QueryFeedDto } from '../dto/query-feed.dto';
import { FeedCandidate, FeedScoredCandidate } from '../feed.types';
import { UserArticleDirection } from '../../digest/entities/user-article-direction.entity';
import { resolveDirection } from '../../scoring/scoring.types';
import { DigestDirection } from '../../digest/entities/digest-item.entity';

const DEFAULT_DAYS = 7;
const DEFAULT_MAX_DAYS = 30;
const DAY_TOTAL_CAP = 100;

interface ResolvedFeedFilters {
  technologyInterestIds: string[];
  sourceIds: string[];
}

@Injectable()
export class FeedQueryService {
  private readonly logger = new LoggingService(FeedQueryService.name);

  constructor(
    @InjectRepository(ArticleAnalysis)
    private readonly analysisRepo: Repository<ArticleAnalysis>,
    @InjectRepository(ArticleTechnologyInterest)
    private readonly articleTechnologyInterestRepo: Repository<ArticleTechnologyInterest>,
    @InjectRepository(Source)
    private readonly sourceRepo: Repository<Source>,
    @InjectRepository(SavedArticle)
    private readonly savedArticleRepo: Repository<SavedArticle>,
    private readonly technologyInterestQueryService: TechnologyInterestQueryService,
    private readonly userQueryService: UserQueryService,
    private readonly userScoringProfileService: UserScoringProfileService,
    private readonly relevanceScoringService: RelevanceScoringService,
    private readonly personalArticleLinkService: PersonalArticleLinkService,
    @Optional()
    @InjectRepository(UserArticleDirection)
    private readonly directionRepo?: Repository<UserArticleDirection>,
  ) {}

  async getFeed(userId: string, query: QueryFeedDto): Promise<FeedResponseDto> {
    const isSaved = query.saved === true;
    this.validateFilterCombination(query, isSaved);

    const user = await this.userQueryService.findById(userId);

    const [technologyInterestIds, sourceIds] = await Promise.all([
      this.resolveTechnologyInterestFilter(query.technology, query.interest),
      this.resolveSourceFilter(query.source),
    ]);
    const filters: ResolvedFeedFilters = { technologyInterestIds, sourceIds };

    const maxDays = Number(process.env.FEED_MAX_DAYS) || DEFAULT_MAX_DAYS;
    const days = Math.min(query.days ?? DEFAULT_DAYS, maxDays);
    const timezone = user.timezone!;
    const todayStr = getLocalDateString(new Date(), timezone);
    const beforeDateStr = query.dateTo ?? query.beforeDate ?? todayStr;
    const rangeStartStr = query.dateFrom ?? addDaysToDateString(beforeDateStr, -(days - 1));
    const requestedDays = this.calendarDaysBetween(rangeStartStr, beforeDateStr);
    if (requestedDays < 1) {
      throw new BadRequestException('dateFrom must be on or before dateTo');
    }
    if (requestedDays > maxDays) {
      throw new BadRequestException(`Date range cannot exceed ${maxDays} days`);
    }
    const effectiveDays = query.dateFrom || query.dateTo ? requestedDays : days;

    const toDateExclusive = zonedEndOfDayExclusiveUTC(beforeDateStr, timezone);
    let fromDateInclusive = zonedStartOfDayUTC(rangeStartStr, timezone);

    // Permanent 30-day floor (FEED_MAX_DAYS-configurable) — unconditional for every path except
    // saved=true, which must always be able to surface a user's own saved articles regardless of
    // age (see coder.md decision #2).
    if (!isSaved) {
      const floorDateStr = addDaysToDateString(todayStr, -(maxDays - 1));
      const floorDate = zonedStartOfDayUTC(floorDateStr, timezone);
      if (floorDate.getTime() > fromDateInclusive.getTime()) {
        fromDateInclusive = floorDate;
      }
    }

    const analyses = isSaved
      ? await this.fetchSavedCandidates(userId, fromDateInclusive, toDateExclusive)
      : await this.fetchNonSavedCandidates(fromDateInclusive, toDateExclusive, filters);

    const scored = await this.scoreCandidates(userId, analyses, isSaved);

    const dayStrings = this.buildDayRange(beforeDateStr, effectiveDays);
    const byDay = this.groupByLocalDay(scored, timezone);
    const rawDayGroups = dayStrings.map((date) => ({
      date,
      items: this.capAndDistributeForDay(byDay.get(date) ?? [], {
        isSaved,
      }),
    }));

    const dayGroups = await this.renderDayGroups(userId, rawDayGroups);

    this.logger.info('Feed computed', {
      userId,
      isSaved,
      dayCount: dayStrings.length,
      candidateCount: analyses.length,
      totalSelected: rawDayGroups.reduce((sum, g) => sum + g.items.length, 0),
    });

    return { days: dayGroups };
  }

  private validateFilterCombination(query: QueryFeedDto, isSaved: boolean): void {
    const hasTopicalFilter =
      (query.technology?.length ?? 0) > 0 ||
      (query.interest?.length ?? 0) > 0 ||
      (query.source?.length ?? 0) > 0;

    if (isSaved && hasTopicalFilter) {
      throw new BadRequestException(
        'saved=true cannot be combined with technology/interest/source filters',
      );
    }

    if (query.dateFrom && query.dateTo && query.dateFrom > query.dateTo) {
      throw new BadRequestException('dateFrom must be on or before dateTo');
    }
  }

  private calendarDaysBetween(fromDate: string, toDate: string): number {
    const [fromYear, fromMonth, fromDay] = fromDate.split('-').map(Number);
    const [toYear, toMonth, toDay] = toDate.split('-').map(Number);
    const from = Date.UTC(fromYear, fromMonth - 1, fromDay);
    const to = Date.UTC(toYear, toMonth - 1, toDay);
    return Math.floor((to - from) / (24 * 60 * 60 * 1000)) + 1;
  }

  private async resolveTechnologyInterestFilter(
    technologyIds?: string[],
    interestIds?: string[],
  ): Promise<string[]> {
    const combined = [...new Set([...(technologyIds ?? []), ...(interestIds ?? [])])];
    if (combined.length === 0) return [];

    const found = await this.technologyInterestQueryService.findByIds(combined);
    const foundIds = new Set(found.map((ti) => ti.id));
    const missing = combined.filter((id) => !foundIds.has(id));
    if (missing.length > 0) {
      throw new BadRequestException(`Unknown technology/interest id(s): ${missing.join(', ')}`);
    }
    return combined;
  }

  private async resolveSourceFilter(sourceIds?: string[]): Promise<string[]> {
    if (!sourceIds || sourceIds.length === 0) return [];
    const uniqueIds = [...new Set(sourceIds)];
    const found = await this.sourceRepo.find({ where: { id: In(uniqueIds), deletedAt: IsNull() } });
    const foundIds = new Set(found.map((s) => s.id));
    const missing = uniqueIds.filter((id) => !foundIds.has(id));
    if (missing.length > 0) {
      throw new BadRequestException(`Unknown source id(s): ${missing.join(', ')}`);
    }
    return uniqueIds;
  }

  private async fetchNonSavedCandidates(
    fromDateInclusive: Date,
    toDateExclusive: Date,
    filters: ResolvedFeedFilters,
  ): Promise<ArticleAnalysis[]> {
    const qb = this.analysisRepo
      .createQueryBuilder('aa')
      .innerJoinAndSelect('aa.article', 'a')
      .innerJoinAndSelect('a.source', 's')
      .where('aa.deletedAt IS NULL')
      .andWhere('aa.fullAnalysisAt IS NOT NULL')
      .andWhere('aa.invalidatedAt IS NULL')
      .andWhere(
        `NOT ((COALESCE(a."contentExtractionConfig"->>'method', '') IN ('opengraph', 'json_ld')) AND COALESCE(length(a."rawContent"), 0) < 240)`,
      )
      .andWhere('aa.preScreenIsRelevant = true')
      .andWhere('a.deletedAt IS NULL')
      .andWhere('s.deletedAt IS NULL')
      .andWhere('a.status = :status', { status: ArticleStatus.ANALYZED })
      .andWhere('a.publishedAt >= :fromDate', { fromDate: fromDateInclusive })
      .andWhere('a.publishedAt < :toDate', { toDate: toDateExclusive });

    if (filters.sourceIds.length > 0) {
      qb.andWhere('a.sourceId IN (:...sourceIds)', { sourceIds: filters.sourceIds });
    }

    if (filters.technologyInterestIds.length > 0) {
      qb.andWhere(
        `EXISTS (SELECT 1 FROM article_technology_interests ati ` +
          `WHERE ati."articleId" = aa."articleId" AND ati."technologyInterestId" IN (:...technologyInterestIds))`,
        { technologyInterestIds: filters.technologyInterestIds },
      );
    }

    return qb.getMany();
  }

  // Two-query batch pattern (find saved article ids in range, then batch-fetch their analyses) —
  // avoids a raw cross-repository join and keeps SavedArticle's own filtering (userId, date
  // range) independent from ArticleAnalysis's eligibility filtering.
  private async fetchSavedCandidates(
    userId: string,
    fromDateInclusive: Date,
    toDateExclusive: Date,
  ): Promise<ArticleAnalysis[]> {
    const savedRows = await this.savedArticleRepo
      .createQueryBuilder('sa')
      .innerJoinAndSelect('sa.article', 'a')
      .where('sa.userId = :userId', { userId })
      .andWhere('a.deletedAt IS NULL')
      .andWhere('a.publishedAt >= :fromDate', { fromDate: fromDateInclusive })
      .andWhere('a.publishedAt < :toDate', { toDate: toDateExclusive })
      .getMany();

    const articleIds = savedRows.map((row) => row.articleId);
    if (articleIds.length === 0) return [];

    return this.analysisRepo
      .createQueryBuilder('aa')
      .innerJoinAndSelect('aa.article', 'a')
      .innerJoinAndSelect('a.source', 's')
      .where('aa.deletedAt IS NULL')
      .andWhere('aa.fullAnalysisAt IS NOT NULL')
      .andWhere('aa.invalidatedAt IS NULL')
      .andWhere(
        `NOT ((COALESCE(a."contentExtractionConfig"->>'method', '') IN ('opengraph', 'json_ld')) AND COALESCE(length(a."rawContent"), 0) < 240)`,
      )
      .andWhere('aa.preScreenIsRelevant = true')
      .andWhere('a.status = :status', { status: ArticleStatus.ANALYZED })
      .andWhere('aa.articleId IN (:...articleIds)', { articleIds })
      .getMany();
  }

  private async scoreCandidates(
    userId: string,
    analyses: ArticleAnalysis[],
    isSaved: boolean,
  ): Promise<FeedScoredCandidate[]> {
    if (analyses.length === 0) return [];

    const articleIds = analyses.map((a) => a.articleId);
    const sourceIds = [...new Set(analyses.map((a) => a.article.sourceId))];

    const [
      { technologyInterestIdsByArticle, technologyIdsByArticle, interestIdsByArticle },
      profile,
    ] = await Promise.all([
      this.buildScorableMaps(articleIds),
      this.userScoringProfileService.buildProfile(userId, sourceIds),
    ]);

    const candidates: FeedCandidate[] = analyses.map((analysis) => ({
      analysis,
      technologyInterestIds: technologyInterestIdsByArticle.get(analysis.articleId) ?? [],
      technologyIds: technologyIdsByArticle.get(analysis.articleId) ?? [],
      interestIds: interestIdsByArticle.get(analysis.articleId) ?? [],
      alwaysInclude: isSaved,
    }));

    const persisted = this.directionRepo
      ? await this.directionRepo.find({ where: { userId, articleId: In(articleIds) } })
      : [];
    const persistedByArticle = new Map(persisted.map((row) => [row.articleId, row.direction]));
    return candidates
      .map((candidate) => {
        const direction = resolveDirection(
          candidate.analysis,
          this.isDiscoverExcluded(candidate.analysis)
            ? null
            : persistedByArticle.get(candidate.analysis.articleId),
        );
        return {
        candidate,
        direction,
        result: this.relevanceScoringService.computeScore(candidate, profile, direction),
      };})
      .filter((item) => item.candidate.alwaysInclude || item.result.eligible);
  }

  // Batch-load article taxonomy once so feed scoring stays independent of retired stream tables.
  private async buildScorableMaps(articleIds: string[]): Promise<{
    technologyInterestIdsByArticle: Map<string, string[]>;
    technologyIdsByArticle: Map<string, string[]>;
    interestIdsByArticle: Map<string, string[]>;
  }> {
    const technologyInterests = await this.articleTechnologyInterestRepo.find({
      where: { articleId: In(articleIds) },
      relations: { technologyInterest: true },
    });
    const technologyInterestIdsByArticle = new Map<string, string[]>();
    const technologyIdsByArticle = new Map<string, string[]>();
    const interestIdsByArticle = new Map<string, string[]>();
    for (const t of technologyInterests) {
      technologyInterestIdsByArticle.set(t.articleId, [
        ...(technologyInterestIdsByArticle.get(t.articleId) ?? []),
        t.technologyInterestId,
      ]);
      const target =
        t.technologyInterest.kind === TechnologyInterestKind.TECHNOLOGY
          ? technologyIdsByArticle
          : interestIdsByArticle;
      target.set(t.articleId, [...(target.get(t.articleId) ?? []), t.technologyInterestId]);
    }
    return { technologyInterestIdsByArticle, technologyIdsByArticle, interestIdsByArticle };
  }

  // Descending, most-recent-first — [beforeDate, beforeDate-1, ..., beforeDate-(days-1)].
  private buildDayRange(beforeDateStr: string, days: number): string[] {
    const result: string[] = [];
    for (let i = 0; i < days; i++) {
      result.push(addDaysToDateString(beforeDateStr, -i));
    }
    return result;
  }

  private groupByLocalDay(
    scored: FeedScoredCandidate[],
    timezone: string,
  ): Map<string, FeedScoredCandidate[]> {
    const byDay = new Map<string, FeedScoredCandidate[]>();
    for (const item of scored) {
      const publishedAt = item.candidate.analysis.article.publishedAt;
      if (!publishedAt) continue; // SQL bounds already exclude nulls; defensive only.
      const dateStr = getLocalDateString(publishedAt, timezone);
      const list = byDay.get(dateStr);
      if (list) {
        list.push(item);
      } else {
        byDay.set(dateStr, [item]);
      }
    }
    return byDay;
  }

  private capAndDistributeForDay(
    dayCandidates: FeedScoredCandidate[],
    ctx: { isSaved: boolean },
  ): FeedScoredCandidate[] {
    return this.sortByScoreDesc(dayCandidates).slice(
      0,
      ctx.isSaved ? DAY_TOTAL_CAP : DAY_TOTAL_CAP,
    );
  }

  private sortByScoreDesc(items: FeedScoredCandidate[]): FeedScoredCandidate[] {
    return [...items].sort((a, b) => b.result.score - a.result.score);
  }

  private async renderDayGroups(
    userId: string,
    rawDayGroups: Array<{ date: string; items: FeedScoredCandidate[] }>,
  ): Promise<FeedDayGroupDto[]> {
    const finalArticleIds = [
      ...new Set(rawDayGroups.flatMap((g) => g.items.map((i) => i.candidate.analysis.articleId))),
    ];

    // Single batch call on the final, trimmed article set — never the full candidate pool — so
    // this stays O(1) DB round trips regardless of how many candidates were scored.
    const linkMap =
      finalArticleIds.length > 0
        ? await this.personalArticleLinkService.findOrCreateLinksBatch(
            userId,
            finalArticleIds,
            PersonalArticleLinkContext.FEED,
          )
        : new Map<string, string>();
    const directions =
      finalArticleIds.length && this.directionRepo
        ? await this.directionRepo.find({ where: { userId, articleId: In(finalArticleIds) } })
        : [];
    const directionByArticle = new Map(directions.map((row) => [row.articleId, row.direction]));

    const appUrl = process.env.APP_URL ?? '';

    return rawDayGroups.map((group) => ({
      date: group.date,
      articles: group.items.map((item) =>
        this.toFeedArticleItemDto(item, linkMap, appUrl, directionByArticle),
      ),
    }));
  }

  private toFeedArticleItemDto(
    item: FeedScoredCandidate,
    linkMap: Map<string, string>,
    appUrl: string,
    directionByArticle: Map<string, DigestDirection>,
  ): FeedArticleItemDto {
    const { analysis } = item.candidate;
    const linkId = linkMap.get(analysis.articleId);
    return {
      articleId: analysis.articleId,
      title: analysis.article.title,
      displayHeadline: safeDisplayHeadline(analysis.displayHeadline, analysis.article.title),
      affectedTechnology: analysis.affectedTechnology,
      // Falls back to the raw URL only if the batch link call somehow didn't cover this article
      // id — should never happen since finalArticleIds is built from the same rawDayGroups.
      url: linkId ? `${appUrl}/r/${linkId}` : analysis.article.url,
      sourceName: analysis.article.source?.name ?? '',
      publishedAt: analysis.article.publishedAt as Date,
      shortSummary: analysis.shortSummary ?? '',
      whyItMatters: analysis.whyItMatters ?? null,
      protectContent: analysis.protectContent,
      materialType: analysis.materialType,
      score: item.result.score,
      direction: resolveDirection(
        analysis,
        directionByArticle.get(analysis.articleId) ?? item.direction,
      ),
    };
  }

  private inferDirection(analysis: ArticleAnalysis): DigestDirection {
    return resolveDirection(analysis);
  }

  private isDiscoverExcluded(analysis: ArticleAnalysis): boolean {
    const source = analysis.article.source;
    const eligibleDirections = source?.eligibleDirections;
    const isProtectOnlySource =
      source?.role === SourceRole.OPERATIONAL ||
      (Array.isArray(eligibleDirections) &&
        eligibleDirections.length > 0 &&
        !eligibleDirections.includes(SourceDirection.DISCOVER));
    return (
      isProtectOnlySource ||
      analysis.materialType === ArticleMaterialType.RELEASE_NOTES ||
      analysis.releaseData != null
    );
  }
}
