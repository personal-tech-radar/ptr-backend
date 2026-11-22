import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { validate as uuidValidate } from 'uuid';
import { LoggingService } from '../../common/logging/logging.service';
import { FeedCacheInvalidationService } from '../../feed/services/feed-cache-invalidation.service';
import { toContentStreamResponseDto } from '../../taxonomy/dto/content-stream-response.dto';
import { toTechnologyInterestResponseDto } from '../../taxonomy/dto/technology-interest-response.dto';
import { TechnologyInterestCommandService } from '../../taxonomy/services/technology-interest-command.service';
import { TechnologyInterestQueryService } from '../../taxonomy/services/technology-interest-query.service';
import { ContentStreamQueryService } from '../../taxonomy/services/content-stream-query.service';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { OnboardingDto } from '../dto/onboarding.dto';
import { UserTaxonomyResponseDto } from '../dto/user-taxonomy-response.dto';
import { User } from '../entities/user.entity';

@Injectable()
export class OnboardingService {
  private readonly logger = new LoggingService(OnboardingService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly technologyInterestCommandService: TechnologyInterestCommandService,
    private readonly technologyInterestQueryService: TechnologyInterestQueryService,
    private readonly contentStreamQueryService: ContentStreamQueryService,
    private readonly feedCacheInvalidationService: FeedCacheInvalidationService,
  ) {}

  // Safely re-callable: doubles as "change my selections later", no separate endpoint needed.
  // The taxonomy relationship command retains its established transactional boundary. Effective
  // sets are compared before replacement so identical requests avoid writes and cache invalidation.
  async completeOnboarding(userId: string, dto: OnboardingDto): Promise<User> {
    const user = await this.getUserOrFail(userId);
    const currentTechnologyInterests =
      await this.technologyInterestQueryService.findSelectedByUser(userId);
    const technologyCount = dto.technologyInterests.filter(
      (selection) => selection.kind === TechnologyInterestKind.TECHNOLOGY,
    ).length;
    const interestCount = dto.technologyInterests.filter(
      (selection) => selection.kind === TechnologyInterestKind.INTEREST,
    ).length;
    if (technologyCount < 1 || interestCount < 1) {
      throw new BadRequestException('Onboarding requires at least one technology and one interest');
    }

    // Resolve/create + link each technology/interest selection. Stream and level compatibility
    // data remain available to feed/admin consumers, but are no longer onboarding inputs.
    const selectedTechnologyInterestIds: string[] = [];
    for (const selection of dto.technologyInterests) {
      const selected = await this.technologyInterestCommandService.createOrReuse(
        userId,
        selection.kind,
        selection.name,
        selectedTechnologyInterestIds,
      );
      selectedTechnologyInterestIds.push(selected.id);
    }
    const taxonomyChanged = !sameSet(
      currentTechnologyInterests.map((item) => item.id),
      selectedTechnologyInterestIds,
    );
    if (taxonomyChanged) {
      await this.technologyInterestCommandService.removeUnselected(
        userId,
        selectedTechnologyInterestIds,
      );
    }
    // Completion is intentionally independent from email verification; eligibility still requires
    // both timestamps in the feed and digest query paths.
    const requestedGithubUrl = dto.githubUrl ?? null;
    const timezoneChanged = user.timezone !== dto.timezone;
    const githubChanged = user.githubUrl !== requestedGithubUrl;
    const completionChanged = !user.onboardingCompletedAt;
    user.timezone = dto.timezone;
    user.githubUrl = requestedGithubUrl;
    if (!user.onboardingCompletedAt) {
      user.onboardingCompletedAt = new Date();
    }
    const saved =
      timezoneChanged || githubChanged || completionChanged ? await this.userRepo.save(user) : user;

    // Taxonomy and timezone changes affect the effective feed configuration; completion changes
    // also invalidate once so the newly eligible user's cache cannot retain an empty feed.
    if (timezoneChanged || taxonomyChanged || completionChanged) {
      await this.feedCacheInvalidationService.invalidateForUser(userId);
    }

    this.logger.info('User onboarding completed/updated', {
      userId,
      technologyInterestCount: dto.technologyInterests.length,
    });

    return saved;
  }

  async getUserTaxonomy(userId: string): Promise<UserTaxonomyResponseDto> {
    const user = await this.getUserOrFail(userId);

    const [technologyInterests, contentStreams] = await Promise.all([
      this.technologyInterestQueryService.findSelectedByUser(userId),
      this.contentStreamQueryService.findSelectedByUser(userId),
    ]);

    return {
      level: user.level,
      technologyInterests: technologyInterests.map(toTechnologyInterestResponseDto),
      contentStreams: contentStreams.map(toContentStreamResponseDto),
      onboardingCompletedAt: user.onboardingCompletedAt,
    };
  }

  private async getUserOrFail(id: string): Promise<User> {
    if (!uuidValidate(id)) {
      throw new BadRequestException(`Invalid ID format: ${id}`);
    }
    const user = await this.userRepo.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return user;
  }
}

function sameSet(left: string[], right: string[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return leftSet.size === rightSet.size && [...leftSet].every((value) => rightSet.has(value));
}
