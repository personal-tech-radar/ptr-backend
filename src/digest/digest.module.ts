import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AiAnalysisModule } from '../ai-analysis/ai-analysis.module';
import { ArticlesModule } from '../articles/articles.module';
import { FeedFetcherModule } from '../feed-fetcher/feed-fetcher.module';
import { MailModule } from '../mail/mail.module';
import { QueueModule } from '../queue/queue.module';
import { ScoringModule } from '../scoring/scoring.module';
import { TaxonomyModule } from '../taxonomy/taxonomy.module';
import { UserActionsModule } from '../user-actions/user-actions.module';
import { UsersModule } from '../users/users.module';
import { ArticleAnalysis } from '../ai-analysis/entities/article-analysis.entity';
import { ArticleTechnologyInterest } from '../ai-analysis/entities/article-technology-interest.entity';
import { AdminDigestController } from './controllers/admin-digest.controller';
import { DigestItem } from './entities/digest-item.entity';
import { Digest } from './entities/digest.entity';
import { DigestDeliveryFact } from './entities/digest-delivery-fact.entity';
import { Article } from '../articles/entities/article.entity';
import { Source } from '../sources/entities/source.entity';
import { SourceCandidate } from '../sources/entities/source-candidate.entity';
import { SourceIngestionAttempt } from '../sources/entities/source-ingestion-attempt.entity';
import { SourcePromotionEvidence } from '../sources/entities/source-promotion-evidence.entity';
import { SourceTaxonomyObservation } from '../sources/entities/source-taxonomy-observation.entity';
import { SourcePromotionService } from './services/source-promotion.service';
import { DigestProcessor } from './processors/digest.processor';
import { AiDigestService } from './services/ai-digest.service';
import { DigestBootstrapService } from './services/digest-bootstrap.service';
import { DigestQueryService } from './services/digest-query.service';
import { DigestSweepService } from './services/digest-sweep.service';
import { EmailTemplateService } from './services/email-template.service';
import { PersonalDigestBuilderService } from './services/personal-digest-builder.service';
import { DigestArchive } from './entities/digest-archive.entity';
import { DigestArchiveController } from './controllers/digest-archive.controller';
import { AdminDigestArchiveController } from './controllers/admin-digest-archive.controller';
import { DigestArchiveService } from './services/digest-archive.service';
import { UserArticleDirection } from './entities/user-article-direction.entity';
import { ArticleDirectionBackfillService } from './services/article-direction-backfill.service';
import { User } from '../users/entities/user.entity';
import { AdminDigestDeliveryService } from './services/admin-digest-delivery.service';
import { AdminDigestReplayService } from './services/admin-digest-replay.service';

// Wires digest generation, delivery, archive, and administrator surfaces.
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Digest,
      DigestItem,
      ArticleAnalysis,
      ArticleTechnologyInterest,
      Article,
      Source,
      SourceCandidate,
      SourceIngestionAttempt,
      DigestDeliveryFact,
      SourcePromotionEvidence,
      SourceTaxonomyObservation,
      DigestArchive,
      UserArticleDirection,
      User,
    ]),
    MailModule,
    QueueModule,
    AiAnalysisModule,
    ArticlesModule,
    FeedFetcherModule,
    TaxonomyModule,
    ScoringModule,
    UserActionsModule,
    UsersModule,
  ],
  controllers: [AdminDigestController, AdminDigestArchiveController, DigestArchiveController],
  providers: [
    AiDigestService,
    EmailTemplateService,
    PersonalDigestBuilderService,
    DigestSweepService,
    DigestQueryService,
    DigestProcessor,
    DigestBootstrapService,
    SourcePromotionService,
    DigestArchiveService,
    ArticleDirectionBackfillService,
    AdminDigestDeliveryService,
    AdminDigestReplayService,
  ],
  exports: [DigestQueryService],
})
export class DigestModule {}
