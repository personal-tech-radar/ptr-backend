import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { getRepositoryToken } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AppModule } from '../app.module';
import { ArticleAnalysis } from '../ai-analysis/entities/article-analysis.entity';
import { AiDigestService } from '../digest/services/ai-digest.service';
import { DigestDirection } from '../digest/entities/digest-item.entity';
import { UserArticleDirection } from '../digest/entities/user-article-direction.entity';
import { TechnologyInterestKind } from '../taxonomy/entities/technology-interest.entity';
import { TechnologyInterestQueryService } from '../taxonomy/services/technology-interest-query.service';
import { User } from '../users/entities/user.entity';

const WINDOW_DAYS = 7;

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['warn', 'error'] });
  try {
    const analysisRepo = app.get<Repository<ArticleAnalysis>>(getRepositoryToken(ArticleAnalysis));
    const directionRepo = app.get<Repository<UserArticleDirection>>(
      getRepositoryToken(UserArticleDirection),
    );
    const userRepo = app.get<Repository<User>>(getRepositoryToken(User));
    const taxonomy = app.get(TechnologyInterestQueryService);
    const ai = app.get(AiDigestService);
    const cutoff = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const users = await userRepo.find();
    const analyses = await analysisRepo
      .createQueryBuilder('analysis')
      .innerJoinAndSelect('analysis.article', 'article')
      .innerJoinAndSelect('article.source', 'source')
      .where('analysis.fullAnalysisAt IS NOT NULL')
      .andWhere('analysis.invalidatedAt IS NULL')
      .andWhere('article.status = :status', { status: 'analyzed' })
      .andWhere('article.publishedAt >= :cutoff', { cutoff })
      .andWhere('article.deletedAt IS NULL AND source.deletedAt IS NULL')
      .getMany();
    let written = 0;
    for (const user of users) {
      const selected = await taxonomy.findSelectedByUser(user.id);
      const interests = selected
        .filter((item) => item.kind === TechnologyInterestKind.INTEREST)
        .map((item) => item.name);
      const technologies = selected
        .filter((item) => item.kind === TechnologyInterestKind.TECHNOLOGY)
        .map((item) => item.name);
      for (const analysis of analyses) {
        const classification = await ai.classifyDirection(analysis, interests, technologies);
        const direction =
          classification &&
          typeof classification === 'object' &&
          'preferredDirection' in classification
            ? classification.preferredDirection
            : classification;
        if (!direction) continue;
        await directionRepo.upsert({ userId: user.id, articleId: analysis.articleId, direction }, [
          'userId',
          'articleId',
        ]);
        written++;
      }
    }
    const counts = await directionRepo
      .createQueryBuilder('direction')
      .select('direction.direction', 'direction')
      .addSelect('COUNT(*)', 'count')
      .groupBy('direction.direction')
      .getRawMany<{ direction: DigestDirection; count: string }>();
    console.log(
      JSON.stringify({ users: users.length, analyses: analyses.length, written, counts }),
    );
  } finally {
    await app.close();
  }
}

if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
