import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { validate as uuidValidate } from 'uuid';
import { LoggingService } from '../../common/logging/logging.service';
import { HttpService } from '../../common/http/http.service';
import { normalizeUrl } from '../../common/util/url-normalize.util';
import { MetricsService } from '../../common/metrics/metrics.service';
import {
  SourceCandidate,
  SourceCandidateDetectedType,
  SourceCandidateRejectionCode,
  SourceCandidateStatus,
  SourceDiscoveryOrigin,
} from '../entities/source-candidate.entity';
import { Source, SourceCategory, SourceStatus, SourceType } from '../entities/source.entity';
import { SourceCoverage } from '../entities/source-coverage.entity';
import { WebDiscoveryMethod, WebSourceConfig } from '../entities/web-source-config.entity';
import { ContentExtractionService } from './content-extraction.service';
import { DiscoveryResult, SourceDiscoveryService } from './source-discovery.service';
import { SourceIdentityService } from './source-identity.service';

const CANDIDATE_SAMPLE_SIZE = 5;
const DEFAULT_CANDIDATE_CATEGORY = SourceCategory.ENGINEERING_DEEP_DIVES;

export interface CreateSourceCandidateInput {
  url: string;
  seedKey?: string | null;
  origin?: SourceDiscoveryOrigin;
  submittedByUserId?: string | null;
  technologyInterestId?: string | null;
  contentStreamId?: string | null;
  proposedName?: string | null;
  expectedSourceType?: SourceType | null;
  relevanceReason?: string | null;
  proposedConfig?: Record<string, unknown> | null;
}

interface VerifiedCandidateLocation {
  discovery: DiscoveryResult;
  detectedType: SourceCandidateDetectedType;
  articleUrls: string[];
}

// Verifies candidate entry points before making them fetchable through the normal source pipeline.
@Injectable()
export class SourceCandidatesService {
  private readonly logger = new LoggingService(SourceCandidatesService.name);

  constructor(
    @InjectRepository(SourceCandidate)
    private readonly candidateRepo: Repository<SourceCandidate>,
    @InjectRepository(SourceCoverage)
    private readonly sourceCoverageRepo: Repository<SourceCoverage>,
    private readonly httpService: HttpService,
    private readonly sourceDiscoveryService: SourceDiscoveryService,
    private readonly contentExtractionService: ContentExtractionService,
    private readonly sourceIdentityService: SourceIdentityService,
    private readonly metricsService: MetricsService,
  ) {}

  async create(input: CreateSourceCandidateInput): Promise<SourceCandidate> {
    return this.candidateRepo.save(await this.prepareCandidate(input));
  }

  private async prepareCandidate(input: CreateSourceCandidateInput): Promise<SourceCandidate> {
    const normalizedUrl = normalizeUrl(input.url);
    const domain = this.extractDomain(normalizedUrl);
    const existing = await this.candidateRepo.findOne({ where: { normalizedUrl } });

    if (existing) {
      existing.domain = domain;
      if (input.seedKey !== undefined) existing.seedKey = input.seedKey;
      if (input.proposedConfig !== undefined) existing.proposedConfig = input.proposedConfig;
      if (input.submittedByUserId !== undefined)
        existing.submittedByUserId = input.submittedByUserId;
      if (input.technologyInterestId !== undefined)
        existing.technologyInterestId = input.technologyInterestId;
      if (input.contentStreamId !== undefined) existing.contentStreamId = input.contentStreamId;
      if (input.proposedName !== undefined) existing.proposedName = input.proposedName;
      if (input.expectedSourceType !== undefined)
        existing.expectedSourceType = input.expectedSourceType;
      if (input.relevanceReason !== undefined) existing.relevanceReason = input.relevanceReason;
      return existing;
    }

    return this.candidateRepo.create({
      normalizedUrl,
      domain,
      seedKey: input.seedKey ?? null,
      origin: input.origin ?? SourceDiscoveryOrigin.SEED,
      submittedByUserId: input.submittedByUserId ?? null,
      technologyInterestId: input.technologyInterestId ?? null,
      contentStreamId: input.contentStreamId ?? null,
      proposedName: input.proposedName ?? null,
      expectedSourceType: input.expectedSourceType ?? null,
      relevanceReason: input.relevanceReason ?? null,
      proposedConfig: input.proposedConfig ?? null,
      status: SourceCandidateStatus.PENDING,
      lastValidatedAt: null,
    });
  }

  async verifyAndPersist(input: CreateSourceCandidateInput): Promise<SourceCandidate> {
    const normalizedUrl = normalizeUrl(input.url);
    const verified = await this.verifyLocation(
      normalizedUrl,
      input.proposedConfig ?? null,
      input.expectedSourceType ?? null,
    );
    const candidate = await this.prepareCandidate(input);
    return this.persistVerified(candidate, verified);
  }

  async verify(id: string): Promise<SourceCandidate> {
    const candidate = await this.getCandidateOrFail(id);
    try {
      const verified = await this.verifyLocation(
        candidate.normalizedUrl,
        candidate.proposedConfig,
        candidate.expectedSourceType ?? null,
      );
      return await this.persistVerified(candidate, verified);
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      return this.markRejected(
        candidate,
        error instanceof Error ? error.message : String(error),
        SourceCandidateRejectionCode.INVALID_ENTRY_POINT,
      );
    }
  }

  async rejectProcessingFailure(id: string, error: unknown): Promise<SourceCandidate> {
    const candidate = await this.getCandidateOrFail(id);
    return this.markRejected(
      candidate,
      error instanceof Error ? error.message : String(error),
      SourceCandidateRejectionCode.PROCESSING_FAILED,
    );
  }

  private async verifyLocation(
    normalizedUrl: string,
    proposedConfig: Record<string, unknown> | null,
    expectedSourceType: SourceType | null,
  ): Promise<VerifiedCandidateLocation> {
    const discoveryConfig: Partial<WebSourceConfig> = {
      entryUrls: [normalizedUrl],
      articleLinkSelector: (proposedConfig?.['articleLinkSelector'] as string | undefined) ?? null,
    };
    const discovery = await this.sourceDiscoveryService.discoverEntryPoints(
      normalizedUrl,
      discoveryConfig,
    );
    if (!discovery.success || discovery.entryUrls.length === 0) {
      throw new BadRequestException(
        `Candidate has no reachable publication feed or article listing: ${discovery.reason ?? 'no article links found'}`,
      );
    }

    await this.rejectIndividualArticleEntryPoint(normalizedUrl, discovery.feedUrl ?? null);

    const detectedType = this.mapDetectedType(discovery.method, discovery.feedUrl ?? normalizedUrl);
    if (expectedSourceType !== null && String(expectedSourceType) !== String(detectedType)) {
      throw new BadRequestException(
        `Candidate source type does not match expected source type: expected ${expectedSourceType}, detected ${detectedType}`,
      );
    }
    if (detectedType === SourceCandidateDetectedType.WEB) {
      const path = new URL(normalizedUrl).pathname.replace(/\/+$/, '') || '/';
      if (path === '/') {
        throw new BadRequestException(
          'Candidate web URL must be an article-section listing, not a homepage',
        );
      }
    }

    const articleUrls: string[] = [];
    for (const entryUrl of discovery.entryUrls.slice(0, CANDIDATE_SAMPLE_SIZE)) {
      const normalizedEntryUrl = normalizeUrl(entryUrl);
      if (normalizedEntryUrl === normalizedUrl) continue;
      try {
        const response = await this.httpService.request<string>({
          method: 'GET',
          url: normalizedEntryUrl,
          responseType: 'text',
        });
        const extraction = this.contentExtractionService.extract(
          response.data,
          normalizedEntryUrl,
          null,
        );
        if (extraction.success && extraction.isArticle !== false && extraction.title) {
          articleUrls.push(normalizedEntryUrl);
        }
      } catch (error) {
        this.logger.warn('Candidate article validation failed', {
          url: normalizedEntryUrl,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (articleUrls.length === 0) {
      throw new BadRequestException(
        'Candidate URL must expose at least one reachable technical article link; homepages and individual articles are not accepted',
      );
    }

    return { discovery, detectedType, articleUrls };
  }

  private async rejectIndividualArticleEntryPoint(
    normalizedUrl: string,
    discoveredFeedUrl: string | null,
  ): Promise<void> {
    if (discoveredFeedUrl && normalizeUrl(discoveredFeedUrl) === normalizedUrl) return;
    if (!this.looksLikeArticlePath(normalizedUrl)) return;

    try {
      const response = await this.httpService.request<string>({
        method: 'GET',
        url: normalizedUrl,
        responseType: 'text',
      });
      const extraction = this.contentExtractionService.extract(response.data, normalizedUrl, null);
      if (extraction.success && extraction.isArticle === true) {
        throw new BadRequestException(
          'Candidate URL must be a feed or article-section listing, not an individual article',
        );
      }
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      this.logger.info('Candidate entry point could not be classified as an article', {
        url: normalizedUrl,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private looksLikeArticlePath(normalizedUrl: string): boolean {
    const path = new URL(normalizedUrl).pathname.toLowerCase();
    const segments = path.split('/').filter(Boolean);
    if (segments.length === 0) return false;

    const lastSegment = segments[segments.length - 1];
    const listingSegments = new Set([
      'articles',
      'blog',
      'docs',
      'engineering',
      'insights',
      'news',
      'releases',
      'security',
    ]);
    if (listingSegments.has(lastSegment)) return false;

    return (
      segments.length >= 2 ||
      /\/\d{4}\/\d{2}(\/\d{2})?\//.test(path) ||
      lastSegment.split('-').length >= 3
    );
  }

  private async persistVerified(
    candidate: SourceCandidate,
    verified: VerifiedCandidateLocation,
  ): Promise<SourceCandidate> {
    const { source } = await this.createCandidateSource(candidate, verified);
    await this.attachCoverage(source.id, candidate);

    candidate.status = SourceCandidateStatus.VERIFIED;
    candidate.detectedType = verified.detectedType;
    candidate.validationError = null;
    candidate.rejectionCode = null;
    candidate.activatedSourceId = source.id;
    candidate.lastValidatedAt = new Date();
    candidate.proposedConfig = {
      ...(candidate.proposedConfig ?? {}),
      verifiedArticleUrls: verified.articleUrls,
      discoveryMethod: verified.discovery.method,
    };
    const saved = await this.candidateRepo.save(candidate);
    await this.metricsService.increment('source_candidates_total', { outcome: 'verified' });
    this.logger.info('Source candidate verified and made fetchable', {
      id: saved.id,
      sourceId: source.id,
      detectedType: verified.detectedType,
    });
    return saved;
  }

  private async createCandidateSource(
    candidate: SourceCandidate,
    verified: VerifiedCandidateLocation,
  ): Promise<{ source: Source; created: boolean }> {
    const name = candidate.proposedName ?? candidate.domain;
    const category =
      (candidate.proposedConfig?.['category'] as SourceCategory | undefined) ??
      DEFAULT_CANDIDATE_CATEGORY;
    const isFeed =
      (verified.detectedType === SourceCandidateDetectedType.RSS ||
        verified.detectedType === SourceCandidateDetectedType.ATOM ||
        verified.detectedType === SourceCandidateDetectedType.GITHUB_RELEASE) &&
      !!verified.discovery.feedUrl;
    const identityUrl = isFeed ? verified.discovery.feedUrl! : candidate.normalizedUrl;

    const resolution = await this.sourceIdentityService.resolveOrCreate(
      identityUrl,
      async (manager, normalizedUrl) => {
        const source = await manager.save(
          Source,
          manager.create(Source, {
            name,
            url: normalizedUrl,
            type: isFeed
              ? verified.detectedType === SourceCandidateDetectedType.GITHUB_RELEASE
                ? SourceType.GITHUB_RELEASE
                : verified.detectedType === SourceCandidateDetectedType.ATOM
                  ? SourceType.ATOM
                  : SourceType.RSS
              : SourceType.WEB,
            category,
            enabled: true,
            status: SourceStatus.CANDIDATE,
          }),
        );
        if (!isFeed) {
          await manager.save(
            WebSourceConfig,
            manager.create(WebSourceConfig, {
              sourceId: source.id,
              entryUrls: [candidate.normalizedUrl],
              sitemapUrl: verified.discovery.sitemapUrl ?? null,
              preferredDiscoveryMethod: verified.discovery.method,
              articleLinkSelector: verified.discovery.articleLinkSelector ?? null,
              lastValidatedAt: new Date(),
            }),
          );
        }
        return source;
      },
    );
    if (
      !resolution.created &&
      (resolution.source.deletedAt ||
        !resolution.source.enabled ||
        resolution.source.status === SourceStatus.DISABLED)
    ) {
      throw new BadRequestException(
        'Equivalent source exists but is disabled or deleted and cannot back a fetchable candidate',
      );
    }
    return { source: resolution.source, created: resolution.created };
  }

  private async markRejected(
    candidate: SourceCandidate,
    reason: string,
    code: SourceCandidateRejectionCode,
  ): Promise<SourceCandidate> {
    candidate.status = SourceCandidateStatus.REJECTED;
    candidate.validationError = reason;
    candidate.rejectionCode = code;
    candidate.lastValidatedAt = new Date();
    const saved = await this.candidateRepo.save(candidate);
    await this.metricsService.increment('source_candidates_total', { outcome: 'rejected', code });
    return saved;
  }

  private async attachCoverage(sourceId: string, candidate: SourceCandidate): Promise<void> {
    if (!candidate.technologyInterestId) return;
    const existing = await this.sourceCoverageRepo.findOne({
      where: {
        sourceId,
        technologyInterestId: candidate.technologyInterestId,
        contentStreamId: IsNull(),
      },
    });
    if (!existing) {
      await this.sourceCoverageRepo.save(
        this.sourceCoverageRepo.create({
          sourceId,
          technologyInterestId: candidate.technologyInterestId,
          contentStreamId: null,
          origin: candidate.origin,
        }),
      );
    }
  }

  private async getCandidateOrFail(id: string): Promise<SourceCandidate> {
    if (!uuidValidate(id)) throw new BadRequestException(`Invalid ID format: ${id}`);
    const candidate = await this.candidateRepo.findOne({ where: { id } });
    if (!candidate) throw new NotFoundException(`Source candidate ${id} not found`);
    return candidate;
  }

  private mapDetectedType(
    method: DiscoveryResult['method'],
    feedUrl: string,
  ): SourceCandidateDetectedType {
    if (method === WebDiscoveryMethod.RSS) return SourceCandidateDetectedType.RSS;
    if (method === WebDiscoveryMethod.ATOM) {
      if (this.isGithubReleaseFeed(feedUrl)) return SourceCandidateDetectedType.GITHUB_RELEASE;
      return SourceCandidateDetectedType.ATOM;
    }
    return SourceCandidateDetectedType.WEB;
  }

  private isGithubReleaseFeed(feedUrl: string): boolean {
    try {
      const parsed = new URL(feedUrl);
      const segments = parsed.pathname.split('/').filter(Boolean);
      return (
        parsed.hostname.toLowerCase().replace(/^www\./, '') === 'github.com' &&
        segments.length === 3 &&
        segments[2].toLowerCase() === 'releases.atom'
      );
    } catch {
      return false;
    }
  }

  private extractDomain(normalizedUrl: string): string {
    try {
      return new URL(normalizedUrl).hostname.toLowerCase();
    } catch {
      return normalizedUrl;
    }
  }
}
