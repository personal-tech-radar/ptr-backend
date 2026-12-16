import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { QueueModule } from '../queue/queue.module';
import { AdminTechnologyInterestsController } from './controllers/admin-technology-interests.controller';
import { AdminUserTechnologyInterestsController } from './controllers/admin-user-technology-interests.controller';
import { TechnologyInterestController } from './controllers/technology-interest.controller';
import { PublicTaxonomyController } from './controllers/public-taxonomy.controller';
import { TaxonomySourceDiscoveryRequest } from './entities/taxonomy-source-discovery-request.entity';
import { TechnologyInterest } from './entities/technology-interest.entity';
import { UserTechnologyInterest } from './entities/user-technology-interest.entity';
import { TechnologyInterestCommandService } from './services/technology-interest-command.service';
import { TechnologyInterestQueryService } from './services/technology-interest-query.service';
import { TechnologyInterestResolverService } from './services/technology-interest-resolver.service';
import { TaxonomySourceDiscoveryRetryService } from './services/taxonomy-source-discovery-retry.service';
import { TaxonomySourceDiscoverySchedulerService } from './services/taxonomy-source-discovery-scheduler.service';
import { TaxonomySourceDiscoverySweepService } from './services/taxonomy-source-discovery-sweep.service';
import { TaxonomySourceBulkDiscoveryService } from './services/taxonomy-source-bulk-discovery.service';

// Owns taxonomy selection and serialized, cooldown-aware source discovery scheduling.
@Module({
  imports: [
    TypeOrmModule.forFeature([
      TechnologyInterest,
      UserTechnologyInterest,
      // Required by the discovery processor.
      TaxonomySourceDiscoveryRequest,
    ]),
    QueueModule,
  ],
  controllers: [
    TechnologyInterestController,
    PublicTaxonomyController,
    AdminTechnologyInterestsController,
    AdminUserTechnologyInterestsController,
  ],
  providers: [
    TechnologyInterestResolverService,
    TechnologyInterestCommandService,
    TechnologyInterestQueryService,
    TaxonomySourceDiscoveryRetryService,
    TaxonomySourceDiscoverySchedulerService,
    TaxonomySourceDiscoverySweepService,
    TaxonomySourceBulkDiscoveryService,
  ],
  exports: [
    TechnologyInterestResolverService,
    TechnologyInterestCommandService,
    TechnologyInterestQueryService,
    TaxonomySourceDiscoverySchedulerService,
    TaxonomySourceDiscoverySweepService,
    TaxonomySourceBulkDiscoveryService,
  ],
})
export class TaxonomyModule {}
