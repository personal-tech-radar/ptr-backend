import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { ArticleAnalysis } from '../../ai-analysis/entities/article-analysis.entity';
import { ArticleStatus } from '../../articles/entities/article.entity';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { TechnologyInterestQueryService } from '../../taxonomy/services/technology-interest-query.service';
import { User } from '../../users/entities/user.entity';
import { LoggingService } from '../../common/logging/logging.service';
import { UserArticleDirection } from '../entities/user-article-direction.entity';
import { AiDigestService } from './ai-digest.service';

const DIRECTION_WINDOW_DAYS = 7;

@Injectable()
export class ArticleDirectionBackfillService {
  private readonly logger = new LoggingService(ArticleDirectionBackfillService.name);

  constructor(
    @InjectRepository(ArticleAnalysis)
    private readonly analysisRepo: Repository<ArticleAnalysis>,
    @InjectRepository(UserArticleDirection)
    private readonly directionRepo: Repository<UserArticleDirection>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly taxonomyQueryService: TechnologyInterestQueryService,
    private readonly aiDigestService: AiDigestService,
  ) {}

  // Bounded retry loop keeps the portal classified before the next digest without doing AI work in feed requests.
  @Cron('*/15 * * * *')
  async runScheduled(): Promise<void> {
    await this.runOnce();
  }

  async runOnce(): Promise<{
    users: number;
    analyses: number;
    classified: number;
    failed: number;
  }> {
    const cutoff = new Date(Date.now() - DIRECTION_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const analyses = await this.analysisRepo.find({
      where: {
        fullAnalysisAt: Not(IsNull()),
        invalidatedAt: IsNull(),
        article: { status: ArticleStatus.ANALYZED, publishedAt: MoreThanOrEqual(cutoff) },
      },
      relations: { article: { source: true } },
    });
    const validAnalyses = analyses.filter((analysis) => {
      const article = analysis.article;
      const method = String(article.contentExtractionConfig?.method ?? '');
      const bodyLength = article.rawContent?.length ?? 0;
      return !article.deletedAt && !(['opengraph', 'json_ld'].includes(method) && bodyLength < 240);
    });
    const users = await this.userRepo.find({ select: { id: true } });
    let classified = 0;
    let failed = 0;
    for (const user of users) {
      const selections = await this.taxonomyQueryService.findSelectedByUser(user.id);
      const interests = selections
        .filter((item) => item.kind === TechnologyInterestKind.INTEREST)
        .map((item) => item.name);
      const technologies = selections
        .filter((item) => item.kind === TechnologyInterestKind.TECHNOLOGY)
        .map((item) => item.name);
      const existing = validAnalyses.length
        ? await this.directionRepo.find({
            where: { userId: user.id, articleId: In(validAnalyses.map((item) => item.articleId)) },
          })
        : [];
      const existingIds = new Set(existing.map((item) => item.articleId));
      for (const analysis of validAnalyses) {
        if (existingIds.has(analysis.articleId)) continue;
        try {
          const classification = await this.aiDigestService.classifyDirection(
            analysis,
            interests,
            technologies,
          );
          const direction =
            classification &&
            typeof classification === 'object' &&
            'preferredDirection' in classification
              ? classification.preferredDirection
              : classification;
          if (!direction) continue;
          await this.directionRepo.upsert(
            { userId: user.id, articleId: analysis.articleId, direction },
            ['userId', 'articleId'],
          );
          classified++;
        } catch (error) {
          failed++;
          this.logger.warn(`Direction classification deferred for article ${analysis.articleId}`);
        }
      }
    }
    return { users: users.length, analyses: validAnalyses.length, classified, failed };
  }
}
