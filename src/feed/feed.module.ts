import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ArticleAnalysis } from '../ai-analysis/entities/article-analysis.entity';
import { ArticleTechnologyInterest } from '../ai-analysis/entities/article-technology-interest.entity';
import { Article } from '../articles/entities/article.entity';
import { ScoringModule } from '../scoring/scoring.module';
import { Source } from '../sources/entities/source.entity';
import { TaxonomyModule } from '../taxonomy/taxonomy.module';
import { SavedArticle } from '../user-actions/entities/saved-article.entity';
import { UserActionsModule } from '../user-actions/user-actions.module';
import { UsersModule } from '../users/users.module';
import { FeedController } from './controllers/feed.controller';
import { FeedCacheModule } from './feed-cache.module';
import { OnboardingCompletedGuard } from './guards/onboarding-completed.guard';
import { FeedCacheService } from './services/feed-cache.service';
import { FeedQueryService } from './services/feed-query.service';
import { PersonalFeedStatisticsService } from './services/personal-feed-statistics.service';
import { PublicFeedModule } from '../public-feed/public-feed.module';
import { UserArticleDirection } from '../digest/entities/user-article-direction.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Article,
      ArticleAnalysis,
      ArticleTechnologyInterest,
      Source,
      SavedArticle,
      UserArticleDirection,
    ]),
    ScoringModule,
    TaxonomyModule,
    UsersModule,
    UserActionsModule,
    FeedCacheModule,
    PublicFeedModule,
  ],
  controllers: [FeedController],
  providers: [
    FeedQueryService,
    FeedCacheService,
    PersonalFeedStatisticsService,
    OnboardingCompletedGuard,
  ],
})
export class FeedModule {}
