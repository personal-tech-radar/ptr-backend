import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ArticleAnalysis } from '../../ai-analysis/entities/article-analysis.entity';
import { ArticleStatus } from '../../articles/entities/article.entity';
import { PublicArticlesService } from '../../articles/services/public-articles.service';
import { LoggingService } from '../../common/logging/logging.service';
import { zonedEndOfDayExclusiveUTC, zonedStartOfDayUTC } from '../../common/util/timezone.util';
import { PublicFeedResponseDto } from '../dto/public-feed-response.dto';
import { QueryPublicFeedDto } from '../dto/query-public-feed.dto';

// Hardcoded, not env-configurable — mirrors DigestBuilderService.getAnalyzedCandidates' primary-
// tier `qualityScore >= 50` precedent. Applies to the public feed's eligibility gate only —
// PublicFeedPreviewService deliberately has no such hard gate.
export const PUBLIC_FEED_MIN_QUALITY_SCORE = 50;

@Injectable()
export class PublicFeedQueryService {
  private readonly logger = new LoggingService(PublicFeedQueryService.name);

  constructor(
    @InjectRepository(ArticleAnalysis)
    private readonly analysisRepo: Repository<ArticleAnalysis>,
    private readonly publicArticlesService: PublicArticlesService,
  ) {}

  // No day-grouping, no scoring, or legacy stream membership — flat, paginated, strictly
  // publishedAt DESC. No 30-day freshness floor unless the caller explicitly provides dateFrom.
  async getFeed(query: QueryPublicFeedDto): Promise<PublicFeedResponseDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const qb = this.analysisRepo
      .createQueryBuilder('aa')
      .innerJoinAndSelect('aa.article', 'a')
      .innerJoinAndSelect('a.source', 's')
      .where('aa.deletedAt IS NULL')
      .andWhere('aa.fullAnalysisAt IS NOT NULL')
      .andWhere('aa.preScreenIsRelevant = true')
      .andWhere('a.deletedAt IS NULL')
      .andWhere('s.deletedAt IS NULL')
      .andWhere('a.status = :status', { status: ArticleStatus.ANALYZED })
      .andWhere('aa.qualityScore >= :minQuality', { minQuality: PUBLIC_FEED_MIN_QUALITY_SCORE });

    if (query.dateFrom) {
      qb.andWhere('a.publishedAt >= :dateFrom', {
        dateFrom: zonedStartOfDayUTC(query.dateFrom, 'UTC'),
      });
    }
    if (query.dateTo) {
      qb.andWhere('a.publishedAt < :dateTo', {
        dateTo: zonedEndOfDayExclusiveUTC(query.dateTo, 'UTC'),
      });
    }

    const [analyses, total] = await qb
      .orderBy('a.publishedAt', 'DESC', 'NULLS LAST')
      .addOrderBy('a.createdAt', 'DESC')
      .addOrderBy('a.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    this.logger.info('Public feed listed', {
      page,
      limit,
      total,
    });

    const publicArticles = await this.publicArticlesService.mapMany(analyses);
    return {
      data: publicArticles.map((article) => ({ ...article, articleId: article.id })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

}
