import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, Repository } from 'typeorm';
import { ArticleAnalysis } from '../../ai-analysis/entities/article-analysis.entity';
import { Article } from '../../articles/entities/article.entity';
import { Source, SourceStatus } from '../../sources/entities/source.entity';
import { SourceCandidate, SourceCandidateStatus } from '../../sources/entities/source-candidate.entity';
import { PipelineStatisticsDto } from '../dto/pipeline-statistics.dto';

const WINDOW_HOURS = 24;

@Injectable()
export class PublicFeedStatisticsService {
  constructor(
    @InjectRepository(Source)
    private readonly sourceRepo: Repository<Source>,
    @InjectRepository(Article)
    private readonly articleRepo: Repository<Article>,
    @InjectRepository(ArticleAnalysis)
    private readonly analysisRepo: Repository<ArticleAnalysis>,
    @InjectRepository(SourceCandidate)
    private readonly candidateRepo?: Repository<SourceCandidate>,
  ) {}

  async get(selectedForRadar: number | null = null): Promise<PipelineStatisticsDto> {
    const periodEnd = new Date();
    const periodStart = new Date(periodEnd.getTime() - WINDOW_HOURS * 60 * 60 * 1000);
    const [activeSources, candidateSources, articlesCollected, articlesAnalyzed] = await Promise.all([
      this.sourceRepo.count({ where: { status: SourceStatus.ACTIVE } }),
      this.countCandidateSourcesAwaitingPromotion(),
      this.articleRepo.count({ where: { createdAt: Between(periodStart, periodEnd) } }),
      this.analysisRepo.count({ where: { fullAnalysisAt: Between(periodStart, periodEnd) } }),
    ]);

    return {
      period: 'Last 24h',
      activeSources,
      articlesCollected,
      articlesAnalyzed,
      selectedForRadar,
      candidateSources,
    };
  }

  private async countCandidateSourcesAwaitingPromotion(): Promise<number> {
    if (!this.candidateRepo) return 0;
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
