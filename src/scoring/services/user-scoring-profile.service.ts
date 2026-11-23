import { Injectable } from '@nestjs/common';
import { LoggingService } from '../../common/logging/logging.service';
import { UserSourcePreferenceService } from '../../sources/services/user-source-preference.service';
import { TechnologyInterestQueryService } from '../../taxonomy/services/technology-interest-query.service';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { ScoringProfile } from '../scoring.types';

@Injectable()
export class UserScoringProfileService {
  private readonly logger = new LoggingService(UserScoringProfileService.name);

  constructor(
    private readonly technologyInterestQueryService: TechnologyInterestQueryService,
    private readonly userSourcePreferenceService: UserSourcePreferenceService,
  ) {}

  async buildProfile(userId: string, candidateSourceIds: string[]): Promise<ScoringProfile> {
    const [technologyInterests, sourcePreferenceAdjustments] = await Promise.all([
      this.technologyInterestQueryService.findSelectedByUser(userId),
      this.userSourcePreferenceService.getAdjustmentsForSources(userId, candidateSourceIds),
    ]);

    this.logger.info('Built user scoring profile', {
      userId,
      technologyInterestCount: technologyInterests.length,
    });

    return {
      technologyInterestIds: technologyInterests.map((ti) => ti.id),
      technologyIds: technologyInterests
        .filter((ti) => ti.kind === TechnologyInterestKind.TECHNOLOGY)
        .map((ti) => ti.id),
      interestIds: technologyInterests
        .filter((ti) => ti.kind === TechnologyInterestKind.INTEREST)
        .map((ti) => ti.id),
      sourcePreferenceAdjustments,
    };
  }
}
