import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { validate as uuidValidate } from 'uuid';
import { LoggingService } from '../../common/logging/logging.service';
import { HttpService } from '../../common/http/http.service';
import { normalizeUrl } from '../../common/util/url-normalize.util';
import {
  isDisallowedSourcePath,
  isGithubReleaseUrl,
  isGithubReleaseFeedUrl,
  isOperationalSourceUrl,
} from './source-url-policy.util';
import { MetricsService } from '../../common/metrics/metrics.service';
import {
  SourceCandidate,
  SourceCandidateDetectedType,
  SourceCandidateRejectionCode,
  SourceCandidateStatus,
  SourceDiscoveryOrigin,
} from '../entities/source-candidate.entity';
import {
  Source,
  SourceDirection,
  SourceMaturity,
  SourceRole,
  SourceStatus,
  SourceType,
} from '../entities/source.entity';
import { SourceCoverage } from '../entities/source-coverage.entity';
import { WebDiscoveryMethod, WebSourceConfig } from '../entities/web-source-config.entity';
import { ContentExtractionService } from './content-extraction.service';
import { DiscoveryResult, SourceDiscoveryService } from './source-discovery.service';
import { SourceIdentityService } from './source-identity.service';

const CANDIDATE_SAMPLE_SIZE = 5;

function inputRoleFromConfig(config: Record<string, unknown> | null): SourceRole | null {
  return Object.values(SourceRole).includes(config?.['role'] as SourceRole)
    ? (config?.['role'] as SourceRole)
    : null;
}

export interface CreateSourceCandidateInput {
  url: string;
  seedKey?: string | null;
  origin?: SourceDiscoveryOrigin;
  submittedByUserId?: string | null;
  technologyInterestId?: string | null;
  proposedName?: string | null;
  expectedSourceType?: SourceType | null;
  relevanceReason?: string | null;
  proposedConfig?: Record<string, unknown> | null;
  role?: SourceRole;
  eligibleDirections?: SourceDirection[];
  preferredDirection?: SourceDirection | null;
}

interface VerifiedCandidateLocation {
  discovery: DiscoveryResult;
  detectedType: SourceCandidateDetectedType;
  articleUrls: string[];
  canonicalUrl: string;
  diagnostics: Record<string, unknown>;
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
      if (input.proposedName !== undefined) existing.proposedName = input.proposedName;
      if (input.expectedSourceType !== undefined)
        existing.expectedSourceType = input.expectedSourceType;
      if (input.relevanceReason !== undefined) existing.relevanceReason = input.relevanceReason;
      if (input.role !== undefined) {
        existing.role = input.role;
        if (input.eligibleDirections === undefined) {
          existing.eligibleDirections =
            input.role === SourceRole.OPERATIONAL
              ? [SourceDirection.PROTECT]
              : [SourceDirection.DISCOVER, SourceDirection.PROTECT];
        }
        if (input.preferredDirection === undefined) {
          existing.preferredDirection =
            input.role === SourceRole.OPERATIONAL || input.role === SourceRole.SPECIALIST
              ? SourceDirection.PROTECT
              : null;
        }
      }
      if (input.eligibleDirections !== undefined)
        existing.eligibleDirections = input.eligibleDirections;
      if (input.preferredDirection !== undefined)
        existing.preferredDirection = input.preferredDirection;
      return existing;
    }

    return this.candidateRepo.create({
      normalizedUrl,
      domain,
      seedKey: input.seedKey ?? null,
      origin: input.origin ?? SourceDiscoveryOrigin.SEED,
      submittedByUserId: input.submittedByUserId ?? null,
      technologyInterestId: input.technologyInterestId ?? null,
      proposedName: input.proposedName ?? null,
      expectedSourceType: input.expectedSourceType ?? null,
      relevanceReason: input.relevanceReason ?? null,
      proposedConfig: input.proposedConfig ?? null,
      role:
        input.role ??
        (isOperationalSourceUrl(normalizedUrl) ? SourceRole.OPERATIONAL : SourceRole.EDITORIAL),
      eligibleDirections:
        input.eligibleDirections ??
        (isOperationalSourceUrl(normalizedUrl)
          ? [SourceDirection.PROTECT]
          : [SourceDirection.DISCOVER, SourceDirection.PROTECT]),
      preferredDirection:
        input.preferredDirection ??
        (input.role === SourceRole.OPERATIONAL || input.role === SourceRole.SPECIALIST
          ? SourceDirection.PROTECT
          : null),
      status: SourceCandidateStatus.PENDING,
      lastValidatedAt: null,
    });
  }

  async verifyAndPersist(input: CreateSourceCandidateInput): Promise<SourceCandidate> {
    const normalizedUrl = normalizeUrl(input.url);
    const originalProposedUrl =
      typeof input.proposedConfig?.['originalProposedUrl'] === 'string'
        ? input.proposedConfig['originalProposedUrl']
        : normalizedUrl;
    const verified = await this.verifyLocation(
      normalizedUrl,
      {
        ...(input.proposedConfig ?? {}),
        ...(input.role ? { role: input.role } : {}),
      },
      originalProposedUrl,
      input.technologyInterestId,
      input.origin,
    );
    const role =
      input.role ??
      (isOperationalSourceUrl(verified.canonicalUrl)
        ? SourceRole.OPERATIONAL
        : SourceRole.EDITORIAL);
    const candidate = await this.prepareCandidate({
      ...input,
      url: verified.canonicalUrl,
      proposedConfig: {
        ...(input.proposedConfig ?? {}),
        originalProposedUrl,
        role,
      },
      role,
      eligibleDirections:
        input.eligibleDirections ??
        (role === SourceRole.OPERATIONAL
          ? [SourceDirection.PROTECT]
          : [SourceDirection.DISCOVER, SourceDirection.PROTECT]),
      preferredDirection:
        input.preferredDirection ??
        (role === SourceRole.OPERATIONAL || role === SourceRole.SPECIALIST
          ? SourceDirection.PROTECT
          : null),
    });
    return this.persistVerified(candidate, verified);
  }

  async verify(id: string): Promise<SourceCandidate> {
    const candidate = await this.getCandidateOrFail(id);
    if (
      candidate.status === SourceCandidateStatus.REJECTED &&
      candidate.rejectionCode === SourceCandidateRejectionCode.DUPLICATE
    ) {
      return candidate;
    }
    try {
      const originalProposedUrl =
        typeof candidate.proposedConfig?.['originalProposedUrl'] === 'string'
          ? candidate.proposedConfig['originalProposedUrl']
          : candidate.normalizedUrl;
      const verified = await this.verifyLocation(
        candidate.normalizedUrl,
        { ...(candidate.proposedConfig ?? {}), role: candidate.role },
        originalProposedUrl,
        candidate.technologyInterestId,
        candidate.origin,
      );
      const canonicalOwner = await this.candidateRepo.findOne({
        where: { normalizedUrl: verified.canonicalUrl },
      });
      if (canonicalOwner && canonicalOwner.id !== candidate.id) {
        this.mergeCandidateProvenance(canonicalOwner, candidate);
        // Complete the canonical owner's source/coverage persistence first. If that work fails,
        // leave the duplicate pending so the next verification can recover safely. Once the
        // owner is verified, marking the duplicate is terminal and idempotent on retries.
        const persistedOwner = await this.persistVerified(canonicalOwner, verified);
        await this.markDuplicateCandidate(candidate, persistedOwner);
        return persistedOwner;
      }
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
    originalProposedUrl = normalizedUrl,
    technologyInterestId?: string | null,
    origin?: SourceDiscoveryOrigin,
  ): Promise<VerifiedCandidateLocation> {
    const operational = inputRoleFromConfig(proposedConfig) === SourceRole.OPERATIONAL;
    // A previous verification may have widened the stored URL. Keep the original
    // proposal as the scope anchor for taxonomy validation and replacement checks.
    const scopeAnchor = normalizeUrl(originalProposedUrl);
    if (isGithubReleaseUrl(normalizedUrl) && !operational) {
      throw new BadRequestException('GitHub Releases are not supported as source candidates');
    }
    if (isDisallowedSourcePath(normalizedUrl)) {
      throw new BadRequestException(
        'Legal, agreement, privacy, policy, and cookie pages are not supported as source candidates',
      );
    }
    if (
      technologyInterestId &&
      inputRoleFromConfig(proposedConfig) === SourceRole.SPECIALIST &&
      this.isUnscopedSpecialistEntryPoint(normalizedUrl)
    ) {
      throw new BadRequestException(
        'A taxonomy-specific specialist candidate must expose a scoped, verified, technology-scoped publication entry point or feed',
      );
    }

    // A GitHub release page is not a web publication listing. Route it to the repository's
    // dedicated Atom feed so release entries cannot fall through to github.com/resources.
    if (isGithubReleaseUrl(normalizedUrl) && !isGithubReleaseFeedUrl(normalizedUrl)) {
      const releaseFeedUrl = `${new URL(normalizedUrl).origin}/${new URL(normalizedUrl).pathname.split('/').filter(Boolean).slice(0, 2).join('/')}/releases.atom`;
      const discovery = await this.sourceDiscoveryService.discoverEntryPoints(releaseFeedUrl);
      if (!discovery.success || !isGithubReleaseFeedUrl(discovery.feedUrl ?? '')) {
        throw new BadRequestException(
          'GitHub Releases URL did not expose its repository Atom feed',
        );
      }
      return {
        discovery,
        detectedType: this.mapDetectedType(discovery.method),
        articleUrls: discovery.entryUrls.slice(0, CANDIDATE_SAMPLE_SIZE),
        canonicalUrl: normalizeUrl(discovery.feedUrl!),
        diagnostics: { originalProposedUrl, canonicalUrl: normalizeUrl(discovery.feedUrl!) },
      };
    }

    const exact = await this.probeEntryPoint(normalizedUrl);
    const discoveryConfig: Partial<WebSourceConfig> = {
      entryUrls: [normalizedUrl],
      sitemapUrl: this.stringConfigValue(proposedConfig, 'sitemapUrl'),
      articleLinkSelector: (proposedConfig?.['articleLinkSelector'] as string | undefined) ?? null,
      allowedPathPatterns: this.stringArrayConfigValue(proposedConfig, 'allowedPathPatterns'),
      excludedPathPatterns: this.stringArrayConfigValue(proposedConfig, 'excludedPathPatterns'),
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

    if (isGithubReleaseFeedUrl(discovery.feedUrl ?? '') && !operational) {
      throw new BadRequestException('GitHub Releases require an operational source role');
    }

    const detectedType = this.mapDetectedType(discovery.method);
    // GitHub Releases is a real Atom/RSS publication stream, but each item is a release page
    // rather than an editorial article. Do not apply the editorial article-sampling gate here;
    // the normal feed fetcher and article analysis pipeline will process the release entries.
    if (operational && isGithubReleaseFeedUrl(discovery.feedUrl ?? normalizedUrl)) {
      const canonicalUrl = normalizeUrl(discovery.feedUrl ?? normalizedUrl);
      return {
        discovery,
        detectedType,
        articleUrls: discovery.entryUrls.slice(0, CANDIDATE_SAMPLE_SIZE),
        canonicalUrl,
        diagnostics: {
          originalProposedUrl,
          canonicalUrl,
          replacementHistory: this.replacementHistory(
            proposedConfig,
            originalProposedUrl,
            canonicalUrl,
            null,
          ),
        },
      };
    }

    const publicationHost = this.hostOf(exact.ok ? exact.finalUrl : normalizedUrl);
    const interestEditorial =
      origin === SourceDiscoveryOrigin.INTEREST &&
      inputRoleFromConfig(proposedConfig) !== SourceRole.SPECIALIST;
    const technologyScoped = Boolean(technologyInterestId) && !interestEditorial;
    const scopedFeed =
      technologyScoped &&
      (detectedType === SourceCandidateDetectedType.RSS ||
        detectedType === SourceCandidateDetectedType.ATOM) &&
      !isGithubReleaseFeedUrl(discovery.feedUrl ?? normalizedUrl);
    const scopedFeedAnchor = scopedFeed
      ? (this.feedParentSection(scopeAnchor) ?? scopeAnchor)
      : scopeAnchor;
    const ownedEntryUrls = discovery.entryUrls.filter(
      (entryUrl) =>
        this.hostOf(entryUrl) === publicationHost &&
        (!technologyScoped || this.isEntryPathContained(scopedFeedAnchor, entryUrl)),
    );
    if (ownedEntryUrls.length === 0) {
      throw new BadRequestException(
        'Candidate publication listing did not contain any article URLs owned by the submitted publication',
      );
    }

    const articleUrls: string[] = [];
    const articleUrlSet = new Set<string>();
    for (const entryUrl of ownedEntryUrls.slice(0, CANDIDATE_SAMPLE_SIZE)) {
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
        if (
          extraction.success &&
          extraction.isArticle !== false &&
          extraction.title &&
          !articleUrlSet.has(normalizedEntryUrl)
        ) {
          articleUrlSet.add(normalizedEntryUrl);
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

    const replacementCandidates = this.replacementCandidates(
      scopeAnchor,
      exact,
      discovery,
      articleUrls,
      technologyScoped,
    );
    let canonicalUrl: string | null = null;
    let replacementReason: string | null = null;
    for (const candidate of replacementCandidates) {
      const probe = candidate === normalizedUrl ? exact : await this.probeEntryPoint(candidate);
      if (!probe.ok) continue;
      if (
        (detectedType === SourceCandidateDetectedType.WEB || scopedFeed) &&
        technologyScoped &&
        !this.isEntryPathContained(scopedFeedAnchor, probe.finalUrl)
      )
        continue;
      if (
        detectedType === SourceCandidateDetectedType.WEB &&
        exact.statusKnown &&
        !this.articlesBelongToEntry(candidate, articleUrls)
      )
        continue;
      canonicalUrl = probe.finalUrl;
      replacementReason =
        candidate === normalizedUrl
          ? null
          : 'proposed URL was unavailable or masqueraded as a generic page; verified publication root replacement';
      break;
    }
    if (!canonicalUrl) {
      throw new BadRequestException(
        'Candidate URL did not resolve to a verified publication entry point with its own articles',
      );
    }
    if (
      detectedType === SourceCandidateDetectedType.WEB &&
      new URL(canonicalUrl).pathname === '/' &&
      articleUrls.length < 2
    ) {
      throw new BadRequestException(
        'Candidate homepage must expose at least two reachable technical article links',
      );
    }

    return {
      discovery,
      detectedType,
      articleUrls,
      canonicalUrl,
      diagnostics: {
        originalProposedUrl,
        canonicalUrl,
        replacementHistory: this.replacementHistory(
          proposedConfig,
          originalProposedUrl,
          canonicalUrl,
          replacementReason,
        ),
        ...(replacementReason ? { replacementReason } : {}),
      },
    };
  }

  private async probeEntryPoint(
    url: string,
  ): Promise<{ ok: boolean; html: string; finalUrl: string; statusKnown: boolean }> {
    try {
      const response = await this.httpService.request<string>({
        method: 'GET',
        url,
        responseType: 'text',
      });
      if (typeof response.status === 'number' && (response.status < 200 || response.status >= 300))
        return { ok: false, html: '', finalUrl: url, statusKnown: true };
      const finalUrl = normalizeUrl(
        response.url ?? url,
        this.extractCanonical(response.data, response.url ?? url),
      );
      return {
        ok: true,
        html: response.data,
        finalUrl,
        statusKnown: typeof response.status === 'number',
      };
    } catch (error) {
      const status =
        error &&
        typeof error === 'object' &&
        typeof (error as { status?: unknown }).status === 'number'
          ? (error as { status: number }).status
          : null;
      if (status !== null && status >= 400 && status < 500)
        return { ok: false, html: '', finalUrl: url, statusKnown: true };
      return { ok: false, html: '', finalUrl: url, statusKnown: status !== null };
    }
  }

  private extractCanonical(html: string, pageUrl: string): string | null {
    const match = /<link\b[^>]*rel=["'][^"']*canonical[^"']*["'][^>]*>/i.exec(html);
    const href = match?.[0].match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (!href) return null;
    try {
      return new URL(href, pageUrl).toString();
    } catch {
      return null;
    }
  }

  private replacementCandidates(
    originalUrl: string,
    exact: { ok: boolean; finalUrl: string },
    discovery: DiscoveryResult,
    articleUrls: string[],
    preventBroadening = false,
    scopeAnchor = originalUrl,
  ): string[] {
    const candidates = new Set<string>();
    if (exact.ok) candidates.add(exact.finalUrl);
    const original = new URL(originalUrl);
    const firstArticle = articleUrls[0] ? new URL(articleUrls[0]) : null;
    if (firstArticle && this.samePublicationHost(original.hostname, firstArticle.hostname)) {
      const segments = firstArticle.pathname.split('/').filter(Boolean);
      for (let count = Math.min(segments.length, 3); count >= 0; count -= 1) {
        const prefix = segments.slice(0, count);
        const originalSegments = original.pathname.split('/').filter(Boolean);
        const sharesProposedSection =
          (prefix.length === 0 && !exact.ok) ||
          (prefix.length > 0 &&
            originalSegments.slice(0, prefix.length).join('/') === prefix.join('/') &&
            this.isEntryPathContained(scopeAnchor, `${firstArticle.origin}/${prefix.join('/')}`));
        if (sharesProposedSection) {
          candidates.add(
            `${firstArticle.origin}/${prefix.join('/')}`.replace(/\/$/, '') ||
              `${firstArticle.origin}/`,
          );
        }
      }
    }
    if (!preventBroadening && !exact.ok && discovery.entryUrls.length && original.pathname === '/')
      candidates.add(`${original.origin}/`);
    return [...candidates].map((url) => normalizeUrl(url));
  }

  private articlesBelongToEntry(entryUrl: string, articleUrls: string[]): boolean {
    const entry = new URL(entryUrl);
    const entryPath = entry.pathname.replace(/\/+$/, '') || '/';
    return articleUrls.some((articleUrl) => {
      const article = new URL(articleUrl);
      if (!this.samePublicationHost(entry.hostname, article.hostname)) return false;
      return (
        entryPath === '/' ||
        article.pathname === entryPath ||
        article.pathname.startsWith(`${entryPath}/`)
      );
    });
  }

  private isEntryPathContained(parentUrl: string, childUrl: string): boolean {
    try {
      const parent = new URL(parentUrl);
      const child = new URL(childUrl);
      const parentPath = parent.pathname.replace(/\/+$/u, '') || '/';
      const childPath = child.pathname.replace(/\/+$/u, '') || '/';
      if (parentPath === '/') return true;
      return childPath === parentPath || childPath.startsWith(`${parentPath}/`);
    } catch {
      return false;
    }
  }

  private feedParentSection(url: string): string | null {
    try {
      const parsed = new URL(url);
      const segments = parsed.pathname.split('/').filter(Boolean);
      const lastSegment = segments.at(-1)?.toLowerCase() ?? '';
      const feedSuffixes = new Set(['feed', 'feed.xml', 'rss', 'rss.xml', 'atom', 'atom.xml']);
      if (!feedSuffixes.has(lastSegment) || segments.length <= 1) return null;
      parsed.pathname = `/${segments.slice(0, -1).join('/')}/`;
      parsed.search = '';
      parsed.hash = '';
      return normalizeUrl(parsed.toString());
    } catch {
      return null;
    }
  }

  private isUnscopedSpecialistEntryPoint(url: string): boolean {
    const parsed = new URL(url);
    const pathSegments = parsed.pathname
      .split('/')
      .filter(Boolean)
      .map((segment) => segment.toLowerCase());
    const broadPublicationSegments = new Set([
      'articles',
      'blog',
      'engineering',
      'insights',
      'news',
      'security',
      'advisories',
      'vulnerabilities',
    ]);
    const path = parsed.pathname.replace(/\/+$/u, '');
    const queryOnlyPath = new Set(['', 'search', 'find', 'query']).has(pathSegments.at(-1) ?? '');
    return (
      pathSegments.length === 0 ||
      (pathSegments.length === 1 && broadPublicationSegments.has(pathSegments[0])) ||
      queryOnlyPath
    );
  }

  private samePublicationHost(left: string, right: string): boolean {
    return left.toLowerCase().replace(/^www\./, '') === right.toLowerCase().replace(/^www\./, '');
  }

  private hostOf(url: string): string {
    try {
      return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      return '';
    }
  }

  private replacementHistory(
    proposedConfig: Record<string, unknown> | null,
    originalProposedUrl: string,
    canonicalUrl: string,
    reason: string | null,
  ): Array<{ from: string; to: string; reason: string }> {
    const prior = Array.isArray(proposedConfig?.['replacementHistory'])
      ? proposedConfig['replacementHistory'].filter(
          (item): item is { from: string; to: string; reason: string } =>
            !!item &&
            typeof item === 'object' &&
            typeof (item as Record<string, unknown>).from === 'string' &&
            typeof (item as Record<string, unknown>).to === 'string' &&
            typeof (item as Record<string, unknown>).reason === 'string',
        )
      : [];
    if (!reason || originalProposedUrl === canonicalUrl) return prior;
    const last = prior[prior.length - 1];
    if (last?.from === originalProposedUrl && last.to === canonicalUrl) return prior;
    return [...prior, { from: originalProposedUrl, to: canonicalUrl, reason }];
  }

  private mergeCandidateProvenance(target: SourceCandidate, duplicate: SourceCandidate): void {
    const targetConfig = target.proposedConfig ?? {};
    const duplicateConfig = duplicate.proposedConfig ?? {};
    const originals = new Set<string>();
    for (const config of [targetConfig, duplicateConfig]) {
      const original = config['originalProposedUrl'];
      if (typeof original === 'string') originals.add(original);
      const merged = config['mergedOriginalProposedUrls'];
      if (Array.isArray(merged)) {
        for (const value of merged) if (typeof value === 'string') originals.add(value);
      }
    }
    const history = this.dedupeReplacementHistory([
      ...(Array.isArray(targetConfig['replacementHistory'])
        ? targetConfig['replacementHistory']
        : []),
      ...(Array.isArray(duplicateConfig['replacementHistory'])
        ? duplicateConfig['replacementHistory']
        : []),
    ]);
    target.proposedConfig = {
      ...targetConfig,
      ...(originals.size > 0 ? { mergedOriginalProposedUrls: [...originals] } : {}),
      ...(history.length > 0 ? { replacementHistory: history } : {}),
    };
  }

  private async markDuplicateCandidate(
    duplicate: SourceCandidate,
    owner: SourceCandidate,
  ): Promise<void> {
    duplicate.status = SourceCandidateStatus.REJECTED;
    duplicate.rejectionCode = SourceCandidateRejectionCode.DUPLICATE;
    duplicate.validationError = `Canonical candidate ${owner.id} already owns ${owner.normalizedUrl}`;
    duplicate.activatedSourceId = owner.activatedSourceId;
    duplicate.proposedConfig = {
      ...(duplicate.proposedConfig ?? {}),
      canonicalCandidateId: owner.id,
      canonicalUrl: owner.normalizedUrl,
    };
    await this.candidateRepo.save(duplicate);
    await this.metricsService.increment('source_candidates_total', {
      outcome: 'rejected',
      code: SourceCandidateRejectionCode.DUPLICATE,
    });
  }

  private dedupeReplacementHistory(
    values: unknown[],
  ): Array<{ from: string; to: string; reason: string }> {
    const seen = new Set<string>();
    const result: Array<{ from: string; to: string; reason: string }> = [];
    for (const value of values) {
      if (!value || typeof value !== 'object') continue;
      const item = value as Record<string, unknown>;
      if (
        typeof item['from'] !== 'string' ||
        typeof item['to'] !== 'string' ||
        typeof item['reason'] !== 'string'
      )
        continue;
      const key = `${item['from']}\u0000${item['to']}\u0000${item['reason']}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ from: item['from'], to: item['to'], reason: item['reason'] });
    }
    return result;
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

    // These are publication taxonomy/listing routes, even though their depth makes them
    // resemble article slugs. Keep this allowlist narrow: direct article paths still proceed
    // to extraction-based rejection below.
    const terminalTaxonomyListing =
      segments.length >= 2 &&
      (segments[segments.length - 2] === 'tag' || segments[segments.length - 2] === 'category') &&
      segments[segments.length - 1].length > 0;
    const terminalSearchListing =
      segments.length >= 3 &&
      segments.slice(-3, -1).join('/') === 'search/label' &&
      segments[segments.length - 1].length > 0;
    if (terminalTaxonomyListing || terminalSearchListing) return false;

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
    candidate.normalizedUrl = verified.canonicalUrl;
    candidate.domain = this.extractDomain(verified.canonicalUrl);
    const { source } = await this.createCandidateSource(candidate, verified);
    await this.attachCoverage(source.id, candidate);

    candidate.status = SourceCandidateStatus.VERIFIED;
    candidate.detectedType = verified.detectedType;
    candidate.validationError = null;
    candidate.rejectionCode = null;
    candidate.activatedSourceId = source.id;
    candidate.lastValidatedAt = new Date();
    const existingConfig = candidate.proposedConfig ?? {};
    const diagnostics = verified.diagnostics;
    const histories = this.dedupeReplacementHistory([
      ...(Array.isArray(existingConfig['replacementHistory'])
        ? existingConfig['replacementHistory']
        : []),
      ...(Array.isArray(diagnostics['replacementHistory'])
        ? diagnostics['replacementHistory']
        : []),
    ]);
    const mergedOriginals = new Set<string>();
    for (const config of [existingConfig, diagnostics]) {
      for (const key of ['originalProposedUrl', 'canonicalUrl']) {
        const value = config[key];
        if (typeof value === 'string' && key === 'originalProposedUrl') mergedOriginals.add(value);
      }
      const values = config['mergedOriginalProposedUrls'];
      if (Array.isArray(values)) {
        for (const value of values) if (typeof value === 'string') mergedOriginals.add(value);
      }
    }
    candidate.proposedConfig = {
      ...existingConfig,
      verifiedArticleUrls: verified.articleUrls,
      discoveryMethod: verified.discovery.method,
      ...diagnostics,
      ...(histories.length > 0 ? { replacementHistory: histories } : {}),
      ...(mergedOriginals.size > 0 ? { mergedOriginalProposedUrls: [...mergedOriginals] } : {}),
      ...(typeof existingConfig['originalProposedUrl'] === 'string'
        ? { originalProposedUrl: existingConfig['originalProposedUrl'] }
        : {}),
    };
    const saved = await this.candidateRepo.save(candidate);
    await this.metricsService.increment('source_candidates_total', { outcome: 'verified' });
    await this.metricsService.increment('source_discovery_diagnostics_total', {
      outcome: 'verified_candidate',
    });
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
    const isFeed =
      (verified.detectedType === SourceCandidateDetectedType.RSS ||
        verified.detectedType === SourceCandidateDetectedType.ATOM) &&
      !!verified.discovery.feedUrl;
    const identityUrl = isFeed ? verified.discovery.feedUrl! : candidate.normalizedUrl;

    const resolution = await this.sourceIdentityService.resolveOrCreate(
      identityUrl,
      async (manager, normalizedUrl) => {
        const role =
          candidate.role ??
          (isOperationalSourceUrl(candidate.normalizedUrl)
            ? SourceRole.OPERATIONAL
            : SourceRole.EDITORIAL);
        const directions =
          candidate.eligibleDirections ??
          (role === SourceRole.OPERATIONAL
            ? [SourceDirection.PROTECT]
            : [SourceDirection.DISCOVER, SourceDirection.PROTECT]);
        const source = await manager.save(
          Source,
          manager.create(Source, {
            name,
            url: normalizedUrl,
            type: isFeed
              ? verified.detectedType === SourceCandidateDetectedType.ATOM
                ? SourceType.ATOM
                : SourceType.RSS
              : SourceType.WEB,
            enabled: true,
            status: SourceStatus.CANDIDATE,
            maturity: SourceMaturity.CANDIDATE,
            role,
            eligibleDirections: directions,
            preferredDirection:
              candidate.preferredDirection ??
              (role === SourceRole.OPERATIONAL || role === SourceRole.SPECIALIST
                ? SourceDirection.PROTECT
                : null),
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
              allowedPathPatterns: this.stringArrayConfigValue(
                candidate.proposedConfig,
                'allowedPathPatterns',
              ),
              excludedPathPatterns: this.stringArrayConfigValue(
                candidate.proposedConfig,
                'excludedPathPatterns',
              ),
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

  private stringConfigValue(config: Record<string, unknown> | null, key: string): string | null {
    return typeof config?.[key] === 'string' ? (config[key] as string) : null;
  }

  private stringArrayConfigValue(
    config: Record<string, unknown> | null,
    key: string,
  ): string[] | null {
    const value = config?.[key];
    return Array.isArray(value) && value.every((item) => typeof item === 'string')
      ? (value as string[])
      : null;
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
    await this.metricsService.increment('source_discovery_diagnostics_total', {
      outcome: 'article_rejection',
      code,
    });
    return saved;
  }

  private async attachCoverage(sourceId: string, candidate: SourceCandidate): Promise<void> {
    if (!candidate.technologyInterestId) return;
    const existing = await this.sourceCoverageRepo.findOne({
      where: {
        sourceId,
        technologyInterestId: candidate.technologyInterestId,
      },
    });
    if (!existing) {
      await this.sourceCoverageRepo.save(
        this.sourceCoverageRepo.create({
          sourceId,
          technologyInterestId: candidate.technologyInterestId,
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

  private mapDetectedType(method: DiscoveryResult['method']): SourceCandidateDetectedType {
    if (method === WebDiscoveryMethod.RSS) return SourceCandidateDetectedType.RSS;
    if (method === WebDiscoveryMethod.ATOM) return SourceCandidateDetectedType.ATOM;
    return SourceCandidateDetectedType.WEB;
  }

  private extractDomain(normalizedUrl: string): string {
    try {
      return new URL(normalizedUrl).hostname.toLowerCase();
    } catch {
      return normalizedUrl;
    }
  }
}
