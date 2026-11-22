import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { validate as uuidValidate } from 'uuid';
import { LoggingService } from '../../common/logging/logging.service';
import { UpdateTechnologyInterestDto } from '../dto/update-technology-interest.dto';
import { TechnologyInterest, TechnologyInterestKind } from '../entities/technology-interest.entity';
import {
  TaxonomySourceDiscoveryRequest,
  TaxonomySourceDiscoveryStatus,
} from '../entities/taxonomy-source-discovery-request.entity';
import { UserTechnologyInterest } from '../entities/user-technology-interest.entity';
import { normalizeTechnologyInterestName } from '../util/normalize-technology-interest-name.util';
import { TechnologyInterestResolverService } from './technology-interest-resolver.service';
import { TaxonomySourceDiscoverySchedulerService } from './taxonomy-source-discovery-scheduler.service';

@Injectable()
export class TechnologyInterestCommandService {
  private readonly logger = new LoggingService(TechnologyInterestCommandService.name);

  constructor(
    @InjectRepository(TechnologyInterest)
    private readonly technologyInterestRepo: Repository<TechnologyInterest>,
    @InjectRepository(UserTechnologyInterest)
    private readonly userTechnologyInterestRepo: Repository<UserTechnologyInterest>,
    private readonly resolverService: TechnologyInterestResolverService,
    private readonly discoveryScheduler: TaxonomySourceDiscoverySchedulerService,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  // A new catalog row or user selection may trigger discovery. Saving the user's taxonomy is not
  // blocked by the source-discovery quota; discovery is background work and may be deferred.
  async createOrReuse(
    userId: string,
    kind: TechnologyInterestKind,
    name: string,
    excludedIds: string[] = [],
  ): Promise<TechnologyInterest> {
    const { entity, created } = await this.resolverService.resolve(
      kind,
      name,
      undefined,
      excludedIds,
    );

    // Commit the link and its recoverable scheduling intent together.
    const newSelection = await this.dataSource.transaction(async (manager) => {
      const inserted = await manager
        .createQueryBuilder()
        .insert()
        .into(UserTechnologyInterest)
        .values({ userId, technologyInterestId: entity.id })
        .orIgnore()
        .returning('id')
        .execute();
      const selected = created || (Array.isArray(inserted.raw) && inserted.raw.length > 0);
      if (selected) {
        await manager
          .createQueryBuilder()
          .insert()
          .into(TaxonomySourceDiscoveryRequest)
          .values({
            technologyInterestId: entity.id,
            status: TaxonomySourceDiscoveryStatus.FAILED,
            lastScheduledAt: null,
          })
          .orIgnore()
          .execute();
      }
      return selected;
    });
    try {
      await this.discoveryScheduler.schedule(entity.id, userId, !newSelection);
    } catch (error) {
      // The durable request row remains recoverable by the discovery retry scheduler. A quota,
      // queue, or Redis failure must not reject a successful taxonomy selection.
      this.logger.warn('Taxonomy source discovery deferred after selection save', {
        userId,
        technologyInterestId: entity.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    this.logger.info('Technology/interest resolved and linked to user', {
      userId,
      technologyInterestId: entity.id,
      created,
    });

    return entity;
  }

  // Admin creation has no user selection or quota, but shares taxonomy resolution and discovery.
  async createForAdmin(
    kind: TechnologyInterestKind,
    name: string,
  ): Promise<{ entity: TechnologyInterest; created: boolean }> {
    const result = await this.resolverService.resolve(kind, name);
    if (result.created) {
      await this.discoveryScheduler.schedule(result.entity.id);
    }
    this.logger.info('Administrator taxonomy creation resolved', {
      technologyInterestId: result.entity.id,
      created: result.created,
    });
    return result;
  }

  async removeUnselected(userId: string, selectedIds: string[]): Promise<void> {
    const qb = this.userTechnologyInterestRepo
      .createQueryBuilder()
      .delete()
      .where('"userId" = :userId', { userId });
    if (selectedIds.length > 0) {
      qb.andWhere('"technologyInterestId" NOT IN (:...selectedIds)', { selectedIds });
    }
    await qb.execute();
  }

  // Merge user links transactionally, then soft-delete the losing catalog row.
  async merge(winnerId: string, loserId: string): Promise<TechnologyInterest> {
    if (!uuidValidate(winnerId) || !uuidValidate(loserId)) {
      throw new BadRequestException('winnerId and loserId must be valid UUIDs');
    }
    if (winnerId === loserId) {
      throw new BadRequestException('winnerId and loserId must be different');
    }

    return this.dataSource.transaction(async (manager) => {
      const winner = await manager.findOne(TechnologyInterest, { where: { id: winnerId } });
      if (!winner) {
        throw new NotFoundException(`Technology/interest ${winnerId} not found`);
      }

      const loser = await manager.findOne(TechnologyInterest, { where: { id: loserId } });
      if (!loser) {
        throw new NotFoundException(`Technology/interest ${loserId} not found`);
      }

      const loserLinks = await manager.find(UserTechnologyInterest, {
        where: { technologyInterestId: loserId },
      });

      // Check collisions before updating to keep the transaction usable.
      for (const link of loserLinks) {
        const winnerAlreadyLinked = await manager.findOne(UserTechnologyInterest, {
          where: { userId: link.userId, technologyInterestId: winnerId },
        });

        if (winnerAlreadyLinked) {
          await manager.delete(UserTechnologyInterest, { id: link.id });
        } else {
          await manager.update(
            UserTechnologyInterest,
            { id: link.id },
            { technologyInterestId: winnerId },
          );
        }
      }

      // Preserve the losing identity as an alias before soft deletion.
      const mergedAliases = new Set(winner.aliases ?? []);
      mergedAliases.add(loser.normalizedName);
      for (const alias of loser.aliases ?? []) {
        mergedAliases.add(alias);
      }
      winner.aliases = Array.from(mergedAliases);
      await manager.save(TechnologyInterest, winner);

      loser.mergedIntoId = winnerId;
      loser.deletedAt = new Date();
      await manager.save(TechnologyInterest, loser);

      this.logger.info('Technology/interest merged', {
        winnerId,
        loserId,
        reassignedLinks: loserLinks.length,
      });

      return winner;
    });
  }

  // Update names and aliases; kind is immutable and merge is the only consolidation path.
  async update(id: string, dto: UpdateTechnologyInterestDto): Promise<TechnologyInterest> {
    if (!uuidValidate(id)) {
      throw new BadRequestException(`Invalid ID format: ${id}`);
    }

    const entity = await this.technologyInterestRepo.findOne({ where: { id } });
    if (!entity) {
      throw new NotFoundException(`Technology/interest ${id} not found`);
    }

    if (dto.name !== undefined) {
      const normalized = normalizeTechnologyInterestName(dto.name);
      if (normalized !== entity.normalizedName) {
        const collision = await this.technologyInterestRepo
          .createQueryBuilder('ti')
          .withDeleted()
          .where('ti.kind = :kind', { kind: entity.kind })
          .andWhere('ti.normalizedName = :n', { n: normalized })
          .andWhere('ti.id != :id', { id })
          .getOne();

        if (collision) {
          throw new ConflictException(
            `Another technology/interest already uses the name "${dto.name}" — use merge instead of renaming into a duplicate`,
          );
        }
      }
      entity.name = dto.name;
      entity.normalizedName = normalized;
    }

    if (dto.aliases !== undefined) {
      const normalizedAliases = new Set(
        dto.aliases
          .map((alias) => normalizeTechnologyInterestName(alias))
          .filter((alias) => alias.length > 0),
      );
      entity.aliases = Array.from(normalizedAliases);
    }

    const saved = await this.technologyInterestRepo.save(entity);
    this.logger.info('Technology/interest updated', { id: saved.id });
    return saved;
  }
}
