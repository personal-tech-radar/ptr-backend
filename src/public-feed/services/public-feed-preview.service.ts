import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository, SelectQueryBuilder } from 'typeorm';
import { ArticleAnalysis } from '../../ai-analysis/entities/article-analysis.entity';
import { ArticleTechnologyInterest } from '../../ai-analysis/entities/article-technology-interest.entity';
import { ArticleStatus } from '../../articles/entities/article.entity';
import { LoggingService } from '../../common/logging/logging.service';
import {
  addDaysToDateString,
  getLocalDateString,
  zonedStartOfDayUTC,
} from '../../common/util/timezone.util';
import { RelevanceScoringService } from '../../scoring/services/relevance-scoring.service';
import { isDirectionAllowed, ScorableArticle, ScoringProfile } from '../../scoring/scoring.types';
import { DigestDirection } from '../../digest/entities/digest-item.entity';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { TechnologyInterestQueryService } from '../../taxonomy/services/technology-interest-query.service';
import { PreviewFeedArticleItemDto } from '../dto/preview-feed-article-item.dto';
import { PreviewFeedDto } from '../dto/preview-feed.dto';
import { PreviewFeedResponseDto } from '../dto/preview-feed-response.dto';
import { PublicFeedStatisticsService } from './public-feed-statistics.service';
import { safeDisplayHeadline } from '../../ai-analysis/utils/display-headline.util';

const DEFAULT_MAX_DAYS = 30;
const PREVIEW_RESULT_LIMIT = 30;
const MAX_TAXONOMY_IDS = 500;
const MAX_CANDIDATES = 5000;

@Injectable()
export class PublicFeedPreviewService {
  private readonly logger = new LoggingService(PublicFeedPreviewService.name);

  constructor(
    @InjectRepository(ArticleAnalysis)
    private readonly analysisRepo: Repository<ArticleAnalysis>,
    @InjectRepository(ArticleTechnologyInterest)
    private readonly articleTechnologyInterestRepo: Repository<ArticleTechnologyInterest>,
    private readonly technologyInterestQueryService: TechnologyInterestQueryService,
    private readonly relevanceScoringService: RelevanceScoringService,
    private readonly publicFeedStatisticsService: PublicFeedStatisticsService,
  ) {}

  async preview(dto: PreviewFeedDto): Promise<PreviewFeedResponseDto> {
    const latestAvailableDay = dto.latestAvailableDay === true;
    if (latestAvailableDay && (dto.dateFrom || dto.dateTo)) {
      throw new BadRequestException('latestAvailableDay cannot be combined with explicit dates');
    }
    const technologyInterestIds = [...new Set(dto.technologyInterestIds ?? [])];
    if (technologyInterestIds.length > MAX_TAXONOMY_IDS) {
      throw new BadRequestException(`At most ${MAX_TAXONOMY_IDS} taxonomy ids are allowed`);
    }
    const selected = await this.validateTaxonomyIds(technologyInterestIds);
    if (technologyInterestIds.length === 0) {
      return {
        data: [],
        meta: await this.publicFeedStatisticsService.get(0),
        selectedDate: null,
      };
    }
    const latestDate = latestAvailableDay
      ? await this.findLatestEligibleDay(technologyInterestIds)
      : null;
    const dates = latestDate
      ? {
          from: zonedStartOfDayUTC(latestDate, 'UTC'),
          to: zonedStartOfDayUTC(addDaysToDateString(latestDate, 1), 'UTC'),
        }
      : this.validateDateWindow(dto, latestAvailableDay);
    const candidates =
      latestAvailableDay && !latestDate
        ? []
        : await this.fetchCandidates(technologyInterestIds, dates?.from, dates?.to);
    const scored = await this.scoreCandidatesUnbounded(candidates, technologyInterestIds, selected);
    const selectedDate = latestDate;
    const data = this.limitScored(scored, selectedDate);
    const result: PreviewFeedResponseDto = {
      data,
      meta: await this.publicFeedStatisticsService.get(data.length),
      selectedDate,
    };

    this.logger.info('Public feed preview computed', {
      candidateCount: candidates.length,
      resultCount: data.length,
    });

    return result;
  }

  private validateDateWindow(
    dto: PreviewFeedDto,
    latestAvailableDay: boolean,
  ): { from: Date; to: Date } | null {
    if (latestAvailableDay) return null;
    const today = getLocalDateString(new Date(), 'UTC');
    const floor = addDaysToDateString(today, -(DEFAULT_MAX_DAYS - 1));
    const validDate = (value: string): boolean => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const parsed = new Date(`${value}T00:00:00.000Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    };
    if (dto.dateFrom && !validDate(dto.dateFrom)) throw new BadRequestException('Invalid dateFrom');
    if (dto.dateTo && !validDate(dto.dateTo)) throw new BadRequestException('Invalid dateTo');
    const fromDate = dto.dateFrom ?? floor;
    const toDate = dto.dateTo ?? today;
    const historicalSingleDay =
      Boolean(dto.dateFrom && dto.dateTo && dto.dateFrom === dto.dateTo) && fromDate <= today;
    if ((fromDate < floor && !historicalSingleDay) || toDate > today || fromDate > toDate) {
      throw new BadRequestException(`Preview dates must be within ${floor} and ${today}`);
    }
    return {
      from: zonedStartOfDayUTC(fromDate, 'UTC'),
      to: zonedStartOfDayUTC(addDaysToDateString(toDate, 1), 'UTC'),
    };
  }

  // Mirrors OnboardingService's "unknown id -> BadRequestException" validation pattern. Never
  // resolves via TechnologyInterestResolverService/TechnologyInterestCommandService's
  // create-or-reuse path — this endpoint only ever reads the existing catalog.
  private async validateTaxonomyIds(
    technologyInterestIds: string[],
  ): Promise<Array<{ id: string; kind: TechnologyInterestKind; name: string }>> {
    const foundTechnologyInterests =
      await this.technologyInterestQueryService.findByIds(technologyInterestIds);

    const foundTechnologyInterestIds = new Set(foundTechnologyInterests.map((ti) => ti.id));
    const missingTechnologyInterestIds = technologyInterestIds.filter(
      (id) => !foundTechnologyInterestIds.has(id),
    );
    if (missingTechnologyInterestIds.length > 0) {
      throw new BadRequestException(
        `Unknown technology/interest id(s): ${missingTechnologyInterestIds.join(', ')}`,
      );
    }
    return foundTechnologyInterests;
  }

  // Same "successfully analyzed" candidate predicate as FeedQueryService's non-saved path, bounded
  // to the fixed rolling 30-day UTC window — there's no per-request timezone for an anonymous
  // caller. Deliberately NO qualityScore gate here — quality is already a scoring input inside
  // RelevanceScoringService.computeScore's formula.
  private async fetchCandidates(
    technologyInterestIds: string[],
    fromDate: Date | undefined,
    toDate: Date | undefined,
  ): Promise<ArticleAnalysis[]> {
    // A preview without a selected taxonomy is intentionally empty. The public feed itself has
    // no such gate; this only prevents an anonymous preview from presenting an unpersonalized
    // global list as if it matched the submitted profile.
    if (technologyInterestIds.length === 0) return [];

    const query = this.applyCommonEligibility(this.analysisRepo.createQueryBuilder('aa'))
      .select([
        'aa.id',
        'aa.articleId',
        'aa.fullAnalysisAt',
        'aa.invalidatedAt',
        'aa.shortSummary',
        'aa.displayHeadline',
        'aa.affectedTechnology',
        'aa.whyItMatters',
        'aa.protectContent',
        'aa.qualityScore',
        'aa.materialType',
        'aa.contentClassification',
        'aa.releaseData',
        'a.id',
        'a.title',
        'a.url',
        'a.publishedAt',
        'a.sourceId',
        'a.status',
        'a.createdAt',
        's.id',
        's.name',
        's.role',
        's.eligibleDirections',
      ])
      .andWhere(
        `EXISTS (SELECT 1 FROM article_technology_interests ati ` +
          `WHERE ati."articleId" = aa."articleId" ` +
          `AND ati."technologyInterestId" IN (:...technologyInterestIds))`,
        { technologyInterestIds },
      );
    query.andWhere('a.publishedAt >= :fromDate', { fromDate });
    query.andWhere('a.publishedAt < :toDate', { toDate });
    const candidates = await query.take(MAX_CANDIDATES + 1).getMany();
    if (candidates.length > MAX_CANDIDATES) {
      throw new ServiceUnavailableException(
        'Preview candidate set is too large; narrow the date window',
      );
    }
    return candidates;
  }

  // Bounded latest-day design: ask PostgreSQL for one eligible calendar day using indexed
  // publication ordering and deterministic taxonomy/direction predicates, then fetch and score
  // only that day. Exact Protect matching is mirrored by affectedTechnology and evidence checks;
  // the existing TypeScript scorer remains the final authority. This never loads or scores all
  // history and excludes future/null publication timestamps.
  private async findLatestEligibleDay(technologyInterestIds: string[]): Promise<string | null> {
    const today = getLocalDateString(new Date(), 'UTC');
    const tomorrow = addDaysToDateString(today, 1);
    const qb = this.applyCommonEligibility(this.analysisRepo.createQueryBuilder('aa'))
      .select('a."publishedAt"', 'publishedAt')
      .andWhere('a.publishedAt IS NOT NULL')
      .andWhere('a.publishedAt < :tomorrow', { tomorrow: zonedStartOfDayUTC(tomorrow, 'UTC') })
      .andWhere(
        `EXISTS (SELECT 1 FROM article_technology_interests ati WHERE ati."articleId" = aa."articleId" AND ati."technologyInterestId" IN (:...technologyInterestIds))`,
        { technologyInterestIds },
      )
      .andWhere(
        `((aa."contentClassification" IN ('discover', 'both')
            AND s."role" <> 'operational'
            AND aa."materialType" IS DISTINCT FROM 'release_notes'
            AND aa."releaseData" IS NULL
            AND (s."eligibleDirections" IS NULL OR jsonb_typeof(s."eligibleDirections") <> 'array' OR s."eligibleDirections" @> '["discover"]'::jsonb))
          OR (aa."contentClassification" IN ('protect', 'both')
            AND (s."eligibleDirections" IS NULL OR jsonb_typeof(s."eligibleDirections") <> 'array' OR s."eligibleDirections" @> '["protect"]'::jsonb)
            AND EXISTS (SELECT 1 FROM article_technology_interests atiProtect
              INNER JOIN technology_interests tiProtect ON tiProtect."id" = atiProtect."technologyInterestId"
              WHERE atiProtect."articleId" = aa."articleId"
                AND atiProtect."technologyInterestId" IN (:...technologyInterestIds)
                AND tiProtect."kind" = 'technology'
                AND lower(trim(tiProtect."name")) = lower(trim(aa."affectedTechnology")))
            AND jsonb_typeof(aa."protectContent"->'evidence') = 'array'
            AND EXISTS (SELECT 1 FROM jsonb_array_elements(aa."protectContent"->'evidence') evidence
              WHERE jsonb_typeof(evidence) = 'string' AND btrim(evidence #>> '{}') <> '')))`,
        { technologyInterestIds },
      )
      .orderBy('a."publishedAt"', 'DESC')
      .limit(1);
    const row = await qb.getRawOne<{ publishedAt?: string | Date }>();
    return row?.publishedAt ? new Date(row.publishedAt).toISOString().slice(0, 10) : null;
  }

  private applyCommonEligibility(
    query: SelectQueryBuilder<ArticleAnalysis>,
  ): SelectQueryBuilder<ArticleAnalysis> {
    return query
      .innerJoin('aa.article', 'a')
      .innerJoin('a.source', 's')
      .where('aa.deletedAt IS NULL')
      .andWhere('aa.fullAnalysisAt IS NOT NULL')
      .andWhere(`aa."contentClassification" <> 'rejected'`)
      .andWhere('aa.invalidatedAt IS NULL')
      .andWhere('a.deletedAt IS NULL')
      .andWhere('s.deletedAt IS NULL')
      .andWhere('a.status = :status', { status: ArticleStatus.ANALYZED });
  }

  // Flat, independently capped top-30-by-score lists for each direction — deliberately not
  // FeedQueryService's per-stream round-robin distribution/capping algorithm.
  private async scoreCandidates(
    analyses: ArticleAnalysis[],
    technologyInterestIds: string[],
    selected: Array<{ id: string; kind: TechnologyInterestKind; name: string }>,
  ): Promise<PreviewFeedArticleItemDto[]> {
    return this.limitScored(
      await this.scoreCandidatesUnbounded(analyses, technologyInterestIds, selected),
      null,
    );
  }

  private async scoreCandidatesUnbounded(
    analyses: ArticleAnalysis[],
    technologyInterestIds: string[],
    selected: Array<{ id: string; kind: TechnologyInterestKind; name: string }>,
  ): Promise<
    Array<{
      analysis: ArticleAnalysis;
      result: { score: number; breakdown: { direction: DigestDirection } };
    }>
  > {
    if (analyses.length === 0) return [];

    const articleIds = analyses.map((a) => a.articleId);
    const { technologyInterestIdsByArticle, technologyIdsByArticle, interestIdsByArticle } =
      await this.buildScorableMaps(articleIds);

    const selectedTechnologyNamesById = new Map(
      selected
        .filter((item) => item.kind === TechnologyInterestKind.TECHNOLOGY)
        .map((item) => [item.id, item.name.trim().toLocaleLowerCase()] as const),
    );
    const selectedIds = new Set(technologyInterestIds);
    const profile: ScoringProfile = {
      technologyInterestIds,
      technologyIds: selected
        .filter((item) => item.kind === TechnologyInterestKind.TECHNOLOGY)
        .map((item) => item.id),
      interestIds: selected
        .filter((item) => item.kind === TechnologyInterestKind.INTEREST)
        .map((item) => item.id),
    };

    const scored = analyses
      .map((analysis) => {
        const scorable: ScorableArticle = {
          analysis,
          technologyInterestIds: technologyInterestIdsByArticle.get(analysis.articleId) ?? [],
          technologyIds: technologyIdsByArticle.get(analysis.articleId) ?? [],
          interestIds: interestIdsByArticle.get(analysis.articleId) ?? [],
        };
        const affectedTechnology = analysis.affectedTechnology?.trim().toLocaleLowerCase() ?? '';
        const protectExact =
          scorable.technologyIds?.some(
            (id) => selectedTechnologyNamesById.get(id) === affectedTechnology,
          ) &&
          Array.isArray(analysis.protectContent?.evidence) &&
          analysis.protectContent.evidence.some(
            (item) => typeof item === 'string' && item.trim().length > 0,
          );
        const options = [DigestDirection.PROTECT, DigestDirection.DISCOVER]
          .filter((direction) => isDirectionAllowed(analysis, direction))
          .filter((direction) =>
            direction === DigestDirection.PROTECT
              ? protectExact
              : scorable.technologyInterestIds.some((id) => selectedIds.has(id)),
          )
          .map((direction) => ({
            analysis,
            result: this.relevanceScoringService.computeScore(scorable, profile, direction),
          }))
          .filter((option) => option.result.eligible);
        // A valid BOTH article belongs to Protect first; Discover is only the fallback when
        // Protect's exact technology/evidence gate did not pass.
        return (
          options.find((option) => option.result.breakdown.direction === DigestDirection.PROTECT) ??
          options.find((option) => option.result.breakdown.direction === DigestDirection.DISCOVER)
        );
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    return scored;
  }

  private limitScored(
    scored: Array<{
      analysis: ArticleAnalysis;
      result: { score: number; breakdown: { direction: DigestDirection } };
    }>,
    selectedDate: string | null,
  ): PreviewFeedArticleItemDto[] {
    const selected = selectedDate
      ? scored.filter((item) => {
          const publishedAt = item.analysis.article.publishedAt;
          return (
            publishedAt != null && new Date(publishedAt).toISOString().slice(0, 10) === selectedDate
          );
        })
      : scored;
    const byDirection = (direction: DigestDirection) =>
      selected
        .filter((item) => item.result.breakdown.direction === direction)
        .sort((a, b) => b.result.score - a.result.score)
        .slice(0, PREVIEW_RESULT_LIMIT);
    return [...byDirection(DigestDirection.PROTECT), ...byDirection(DigestDirection.DISCOVER)].map(
      (item) => this.toItemDto(item.analysis, item.result.score, item.result.breakdown.direction),
    );
  }

  // Same batched, two-query lookup pattern as FeedQueryService.buildScorableMaps — O(1) DB round
  // trips regardless of candidate count, not N+1.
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
      const list = technologyInterestIdsByArticle.get(t.articleId) ?? [];
      list.push(t.technologyInterestId);
      technologyInterestIdsByArticle.set(t.articleId, list);
      const target =
        t.technologyInterest.kind === TechnologyInterestKind.TECHNOLOGY
          ? technologyIdsByArticle
          : interestIdsByArticle;
      target.set(t.articleId, [...(target.get(t.articleId) ?? []), t.technologyInterestId]);
    }

    return {
      technologyInterestIdsByArticle,
      technologyIdsByArticle,
      interestIdsByArticle,
    };
  }

  private toItemDto(
    analysis: ArticleAnalysis,
    score: number,
    direction: PreviewFeedArticleItemDto['direction'],
  ): PreviewFeedArticleItemDto {
    return {
      articleId: analysis.articleId,
      title: analysis.article.title,
      displayHeadline: safeDisplayHeadline(
        analysis.displayHeadline,
        analysis.article.title,
        analysis.affectedTechnology,
      ),
      affectedTechnology: analysis.affectedTechnology,
      url: analysis.article.url,
      sourceName: analysis.article.source?.name ?? '',
      publishedAt: analysis.article.publishedAt as Date,
      shortSummary: analysis.shortSummary ?? '',
      whyItMatters: analysis.whyItMatters ?? null,
      protectContent: analysis.protectContent ?? null,
      materialType: analysis.materialType,
      contentClassification: analysis.contentClassification,
      score,
      direction,
    };
  }
}
