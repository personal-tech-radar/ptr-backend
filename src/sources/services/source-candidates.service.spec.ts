/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
jest.mock('jsdom', () => ({ JSDOM: jest.fn() }));
jest.mock('@mozilla/readability', () => ({ Readability: jest.fn() }));

import {
  SourceCandidateDetectedType,
  SourceCandidateStatus,
  SourceDiscoveryOrigin,
} from '../entities/source-candidate.entity';
import { SourceDirection, SourceRole, SourceStatus, SourceType } from '../entities/source.entity';
import { WebDiscoveryMethod } from '../entities/web-source-config.entity';
import { SourceCandidatesService } from './source-candidates.service';

describe('SourceCandidatesService', () => {
  const candidateRepo = {
    findOne: jest.fn(),
    create: jest.fn((value) => value),
    save: jest.fn((value) => Promise.resolve({ id: 'candidate-1', ...value })),
  };
  const coverageRepo = {
    findOne: jest.fn(),
    create: jest.fn((value) => value),
    save: jest.fn((value) => Promise.resolve(value)),
  };
  const httpService = { request: jest.fn() };
  const discoveryService = { discoverEntryPoints: jest.fn() };
  const extractionService = { extract: jest.fn() };
  const sourceIdentityService = { resolveOrCreate: jest.fn() };
  const metrics = { increment: jest.fn() };
  let service: SourceCandidatesService;

  beforeEach(() => {
    jest.clearAllMocks();
    candidateRepo.findOne.mockResolvedValue(null);
    coverageRepo.findOne.mockResolvedValue(null);
    discoveryService.discoverEntryPoints.mockResolvedValue({
      success: true,
      method: WebDiscoveryMethod.CHEERIO,
      entryUrls: [
        'https://example.com/engineering/article-one',
        'https://example.com/engineering/article-two',
      ],
      articleLinkSelector: 'article a',
    });
    httpService.request.mockResolvedValue({ data: '<article>technical article</article>' });
    extractionService.extract.mockImplementation((_html: string, url: string) => ({
      success: true,
      isArticle: url.includes('/article-'),
      title: 'Technical article',
    }));
    sourceIdentityService.resolveOrCreate.mockImplementation(
      async (
        _url: string,
        create: (manager: unknown, normalizedUrl: string) => Promise<unknown>,
      ) => {
        const manager = {
          create: jest.fn((_entity, value) => value),
          save: jest.fn((_entity, value) => Promise.resolve({ id: 'source-1', ...value })),
        };
        const source = await create(manager, 'https://example.com/engineering');
        return { source, created: true };
      },
    );
    service = new SourceCandidatesService(
      candidateRepo as never,
      coverageRepo as never,
      httpService as never,
      discoveryService as never,
      extractionService as never,
      sourceIdentityService as never,
      metrics as never,
    );
  });

  it('verifies a section and persists a fetchable web candidate with taxonomy coverage', async () => {
    const result = await service.verifyAndPersist({
      url: 'https://example.com/engineering',
      origin: SourceDiscoveryOrigin.TECHNOLOGY,
      technologyInterestId: 'taxonomy-1',
      proposedName: 'Example Engineering',
      expectedSourceType: SourceType.WEB,
    });

    expect(result).toMatchObject({
      status: SourceCandidateStatus.VERIFIED,
      detectedType: SourceCandidateDetectedType.WEB,
      activatedSourceId: 'source-1',
    });
    expect(sourceIdentityService.resolveOrCreate).toHaveBeenCalled();
    expect(coverageRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: 'source-1',
        technologyInterestId: 'taxonomy-1',
      }),
    );
    expect(candidateRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ status: SourceCandidateStatus.VERIFIED }),
    );
  });

  it('persists new sources in candidate state instead of promoting them', async () => {
    await service.verifyAndPersist({ url: 'https://example.com/engineering' });

    const createCallback = sourceIdentityService.resolveOrCreate.mock.calls[0][1];
    const manager = {
      create: jest.fn((_entity, value) => value),
      save: jest.fn((_entity, value) => Promise.resolve(value)),
    };
    await createCallback(manager, 'https://example.com/engineering');
    expect(manager.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ enabled: true, status: SourceStatus.CANDIDATE }),
    );
  });

  it('rejects a web homepage before persisting a candidate', async () => {
    discoveryService.discoverEntryPoints.mockResolvedValue({
      success: true,
      method: WebDiscoveryMethod.CHEERIO,
      entryUrls: ['https://example.com/article-one'],
    });
    await expect(service.verifyAndPersist({ url: 'https://example.com/' })).rejects.toThrow(
      'at least two reachable technical article links',
    );
    expect(candidateRepo.create).not.toHaveBeenCalled();
  });

  it('accepts a web homepage only after two distinct article samples are verified', async () => {
    discoveryService.discoverEntryPoints.mockResolvedValue({
      success: true,
      method: WebDiscoveryMethod.CHEERIO,
      entryUrls: [
        'https://example.com/article-one',
        'https://example.com/article-one',
        'https://example.com/article-two',
      ],
    });

    await expect(service.verifyAndPersist({ url: 'https://example.com/' })).resolves.toMatchObject({
      status: SourceCandidateStatus.VERIFIED,
      detectedType: SourceCandidateDetectedType.WEB,
    });
  });

  it('rechecks a replacement publication root after the proposed URL returns 410', async () => {
    discoveryService.discoverEntryPoints.mockResolvedValue({
      success: true,
      method: WebDiscoveryMethod.SITEMAP,
      entryUrls: [
        'https://blogs.microsoft.com/ai/how-we-built-it',
        'https://blogs.microsoft.com/ai/new-models-arrive',
      ],
    });
    httpService.request.mockImplementation(async ({ url }: { url: string }) => {
      if (url === 'https://blogs.microsoft.com/ai') {
        throw Object.assign(new Error('HTTP 410'), { status: 410 });
      }
      return { status: 200, data: '<article>technical article</article>', url };
    });
    extractionService.extract.mockImplementation((_html: string, url: string) => ({
      success: true,
      isArticle: url.includes('/ai/'),
      title: 'Microsoft AI article',
    }));

    const result = await service.verifyAndPersist({
      url: 'https://blogs.microsoft.com/ai',
      proposedName: 'Microsoft AI',
    });

    expect(result.normalizedUrl).toBe('https://blogs.microsoft.com/');
    expect(result.proposedConfig).toMatchObject({
      originalProposedUrl: 'https://blogs.microsoft.com/ai',
      canonicalUrl: 'https://blogs.microsoft.com/',
      replacementReason: expect.any(String),
    });
  });

  it('does not save a deep URL that serves unrelated generic/root content', async () => {
    discoveryService.discoverEntryPoints.mockResolvedValue({
      success: true,
      method: WebDiscoveryMethod.SITEMAP,
      entryUrls: [
        'https://cloud.google.com/docs/ruby-guide',
        'https://cloud.google.com/docs/cpp-guide',
      ],
    });
    httpService.request.mockResolvedValue({
      status: 200,
      data: '<html><title>Google Cloud</title></html>',
      url: 'https://cloud.google.com/blog/topics/backend-infrastructure',
    });
    extractionService.extract.mockImplementation((_html: string, url: string) => ({
      success: true,
      isArticle: url.includes('/docs/'),
      title: 'Unrelated article',
    }));

    await expect(
      service.verifyAndPersist({
        url: 'https://cloud.google.com/blog/topics/backend-infrastructure',
      }),
    ).rejects.toThrow('verified publication entry point');
    expect(candidateRepo.create).not.toHaveBeenCalled();
  });

  it('does not fetch cross-host sitemap entries before ownership filtering', async () => {
    discoveryService.discoverEntryPoints.mockResolvedValue({
      success: true,
      method: WebDiscoveryMethod.SITEMAP,
      entryUrls: [
        'https://evil.example/steal-article-title',
        'https://example.com/blog/owned-article-title',
      ],
    });
    const requestedUrls: string[] = [];
    httpService.request.mockImplementation(async ({ url }: { url: string }) => {
      requestedUrls.push(url);
      return { status: 200, data: '<article>technical article</article>', url };
    });
    extractionService.extract.mockReturnValue({
      success: true,
      isArticle: true,
      title: 'Owned article',
    });

    await service.verifyAndPersist({ url: 'https://example.com/blog' });

    expect(requestedUrls).not.toContain('https://evil.example/steal-article-title');
  });

  it('preserves the original proposal and replacement history on repeated verification', async () => {
    const candidate = {
      id: '00000000-0000-4000-8000-000000000001',
      normalizedUrl: 'https://blogs.microsoft.com/ai',
      domain: 'blogs.microsoft.com',
      proposedConfig: { originalProposedUrl: 'https://blogs.microsoft.com/ai' },
      status: SourceCandidateStatus.PENDING,
      rejectionCode: null,
      validationError: null,
      activatedSourceId: null,
      lastValidatedAt: null,
    };
    candidateRepo.findOne.mockResolvedValue(candidate);
    discoveryService.discoverEntryPoints.mockResolvedValue({
      success: true,
      method: WebDiscoveryMethod.SITEMAP,
      entryUrls: [
        'https://blogs.microsoft.com/ai/how-we-built-it',
        'https://blogs.microsoft.com/ai/new-models-arrive',
      ],
    });
    httpService.request.mockImplementation(async ({ url }: { url: string }) => {
      if (url === 'https://blogs.microsoft.com/ai') {
        throw Object.assign(new Error('HTTP 410'), { status: 410 });
      }
      return { status: 200, data: '<article>technical article</article>', url };
    });
    extractionService.extract.mockImplementation((_html: string, url: string) => ({
      success: true,
      isArticle: url.includes('/ai/'),
      title: 'Microsoft AI article',
    }));

    await service.verify('00000000-0000-4000-8000-000000000001');
    await service.verify('00000000-0000-4000-8000-000000000001');

    expect(candidate.proposedConfig).toMatchObject({
      originalProposedUrl: 'https://blogs.microsoft.com/ai',
      canonicalUrl: 'https://blogs.microsoft.com/',
      replacementHistory: [
        expect.objectContaining({
          from: 'https://blogs.microsoft.com/ai',
          to: 'https://blogs.microsoft.com/',
        }),
      ],
    });
  });

  it('reuses the canonical candidate when two pending URLs converge on one root', async () => {
    const owner = {
      id: '00000000-0000-4000-8000-000000000011',
      normalizedUrl: 'https://blogs.microsoft.com/',
      domain: 'blogs.microsoft.com',
      proposedConfig: {
        originalProposedUrl: 'https://blogs.microsoft.com/ai',
        canonicalUrl: 'https://blogs.microsoft.com/',
        replacementHistory: [
          {
            from: 'https://blogs.microsoft.com/ai',
            to: 'https://blogs.microsoft.com/',
            reason: 'old',
          },
        ],
      },
      status: SourceCandidateStatus.VERIFIED,
      rejectionCode: null,
      validationError: null,
      activatedSourceId: 'source-1',
      lastValidatedAt: null,
    };
    const duplicate = {
      id: '00000000-0000-4000-8000-000000000012',
      normalizedUrl: 'https://blogs.microsoft.com/ai/research',
      domain: 'blogs.microsoft.com',
      proposedConfig: { originalProposedUrl: 'https://blogs.microsoft.com/ai/research' },
      status: SourceCandidateStatus.PENDING,
      rejectionCode: null,
      validationError: null,
      activatedSourceId: null,
      lastValidatedAt: null,
    };
    candidateRepo.findOne.mockImplementation(
      ({ where }: { where: { id?: string; normalizedUrl?: string } }) => {
        if (where.id === owner.id) return Promise.resolve(owner);
        if (where.id === duplicate.id) return Promise.resolve(duplicate);
        if (where.normalizedUrl === owner.normalizedUrl) return Promise.resolve(owner);
        return Promise.resolve(null);
      },
    );
    discoveryService.discoverEntryPoints.mockResolvedValue({
      success: true,
      method: WebDiscoveryMethod.SITEMAP,
      entryUrls: [
        'https://blogs.microsoft.com/ai/article-one-title',
        'https://blogs.microsoft.com/ai/article-two-title',
      ],
    });
    httpService.request.mockImplementation(async ({ url }: { url: string }) => {
      if (url.endsWith('/ai') || url.endsWith('/ai/research')) {
        throw Object.assign(new Error('HTTP 410'), { status: 410 });
      }
      return { status: 200, data: '<article>technical article</article>', url };
    });
    extractionService.extract.mockImplementation((_html: string, url: string) => ({
      success: true,
      isArticle: url.includes('/ai/'),
      title: 'Microsoft AI article',
    }));

    await service.verify(owner.id);
    candidateRepo.save.mockClear();
    await service.verify(duplicate.id);
    const duplicateSave = candidateRepo.save.mock.calls.find(
      ([value]) => value.id === duplicate.id,
    );
    expect(duplicateSave?.[0]).toMatchObject({
      status: SourceCandidateStatus.REJECTED,
      rejectionCode: 'duplicate',
      activatedSourceId: 'source-1',
      proposedConfig: { canonicalCandidateId: owner.id },
    });
    const requestsBeforeRetry = httpService.request.mock.calls.length;
    await service.verify(duplicate.id);

    expect(candidateRepo.save).toHaveBeenCalled();
    expect(candidateRepo.save).toHaveBeenCalledWith(expect.objectContaining({ id: owner.id }));
    expect(owner.proposedConfig).toMatchObject({
      mergedOriginalProposedUrls: expect.arrayContaining([
        'https://blogs.microsoft.com/ai',
        'https://blogs.microsoft.com/ai/research',
      ]),
      replacementHistory: expect.arrayContaining([
        expect.objectContaining({
          from: 'https://blogs.microsoft.com/ai',
          to: 'https://blogs.microsoft.com/',
        }),
        expect.objectContaining({
          from: 'https://blogs.microsoft.com/ai/research',
          to: 'https://blogs.microsoft.com/',
        }),
      ]),
    });
    expect(httpService.request).toHaveBeenCalledTimes(requestsBeforeRetry);
  });

  it('leaves a duplicate retryable when canonical owner persistence fails', async () => {
    const owner = {
      id: '00000000-0000-4000-8000-000000000021',
      normalizedUrl: 'https://blogs.microsoft.com/',
      domain: 'blogs.microsoft.com',
      proposedConfig: { originalProposedUrl: 'https://blogs.microsoft.com/ai' },
      status: SourceCandidateStatus.PENDING,
      rejectionCode: null,
      validationError: null,
      activatedSourceId: null,
    };
    const duplicate = {
      id: '00000000-0000-4000-8000-000000000022',
      normalizedUrl: 'https://blogs.microsoft.com/ai/research',
      domain: 'blogs.microsoft.com',
      proposedConfig: { originalProposedUrl: 'https://blogs.microsoft.com/ai/research' },
      status: SourceCandidateStatus.PENDING,
      rejectionCode: null,
      validationError: null,
      activatedSourceId: null,
    };
    candidateRepo.findOne.mockImplementation(
      ({ where }: { where: { id?: string; normalizedUrl?: string } }) => {
        if (where.id === owner.id) return Promise.resolve(owner);
        if (where.id === duplicate.id) return Promise.resolve(duplicate);
        if (where.normalizedUrl === owner.normalizedUrl) return Promise.resolve(owner);
        return Promise.resolve(null);
      },
    );
    discoveryService.discoverEntryPoints.mockResolvedValue({
      success: true,
      method: WebDiscoveryMethod.SITEMAP,
      entryUrls: [
        'https://blogs.microsoft.com/ai/article-one-title',
        'https://blogs.microsoft.com/ai/article-two-title',
      ],
    });
    httpService.request.mockImplementation(async ({ url }: { url: string }) => {
      if (url.endsWith('/ai/research')) {
        throw Object.assign(new Error('HTTP 410'), { status: 410 });
      }
      return { status: 200, data: '<article>technical article</article>', url };
    });
    extractionService.extract.mockImplementation((_html: string, url: string) => ({
      success: true,
      isArticle: url.includes('/ai/'),
      title: 'Microsoft AI article',
    }));
    sourceIdentityService.resolveOrCreate.mockRejectedValueOnce(
      new Error('owner persistence failed'),
    );

    await expect(service.verify(duplicate.id)).rejects.toThrow('owner persistence failed');

    expect(duplicate).toMatchObject({
      status: SourceCandidateStatus.PENDING,
      rejectionCode: null,
      activatedSourceId: null,
    });
    expect(candidateRepo.save).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: duplicate.id }),
    );
  });

  it('rejects a GitHub Releases URL before discovery or article probes', async () => {
    await expect(
      service.verifyAndPersist({ url: 'https://github.com/nestjs/nest/releases.atom' }),
    ).rejects.toThrow('GitHub Releases are not supported as source candidates');

    expect(discoveryService.discoverEntryPoints).not.toHaveBeenCalled();
    expect(httpService.request).not.toHaveBeenCalled();
    expect(candidateRepo.create).not.toHaveBeenCalled();
  });

  it('accepts an explicitly operational GitHub Releases feed without editorial article sampling', async () => {
    discoveryService.discoverEntryPoints.mockResolvedValueOnce({
      success: true,
      method: WebDiscoveryMethod.ATOM,
      feedUrl: 'https://github.com/nestjs/nest/releases.atom',
      entryUrls: ['https://github.com/nestjs/nest/releases/tag/v11.0.0'],
    });
    const result = await service.verifyAndPersist({
      url: 'https://github.com/nestjs/nest/releases.atom',
      role: SourceRole.OPERATIONAL,
      eligibleDirections: [SourceDirection.PROTECT],
    });

    expect(result).toMatchObject({
      status: SourceCandidateStatus.VERIFIED,
      role: SourceRole.OPERATIONAL,
      eligibleDirections: [SourceDirection.PROTECT],
    });
    expect(extractionService.extract).not.toHaveBeenCalled();
  });

  it('routes a GitHub Releases page to the repository Atom feed instead of github.com web content', async () => {
    discoveryService.discoverEntryPoints.mockResolvedValueOnce({
      success: true,
      method: WebDiscoveryMethod.ATOM,
      feedUrl: 'https://github.com/angular/angular/releases.atom',
      entryUrls: ['https://github.com/angular/angular/releases/tag/v1.0.0'],
    });

    const result = await service.verifyAndPersist({
      url: 'https://github.com/angular/angular/releases',
      role: SourceRole.OPERATIONAL,
      eligibleDirections: [SourceDirection.PROTECT],
    });

    expect(result.status).toBe(SourceCandidateStatus.VERIFIED);
    expect(discoveryService.discoverEntryPoints).toHaveBeenCalledWith(
      'https://github.com/angular/angular/releases.atom',
    );
    expect(httpService.request).not.toHaveBeenCalled();
    expect(extractionService.extract).not.toHaveBeenCalled();
  });

  it('rejects a scoped listing whose discovered articles escape the proposed path', async () => {
    discoveryService.discoverEntryPoints.mockResolvedValueOnce({
      success: true,
      method: WebDiscoveryMethod.CHEERIO,
      entryUrls: [
        'https://securityweek.com/blog/old-security-post',
        'https://securityweek.com/blog/another-security-post',
      ],
    });

    await expect(
      service.verifyAndPersist({
        url: 'https://securityweek.com/blog/tag/angular',
        technologyInterestId: 'angular-taxonomy',
      }),
    ).rejects.toThrow('did not contain any article URLs owned by the submitted publication');
    expect(candidateRepo.create).not.toHaveBeenCalled();
  });

  it('does not attach a generic specialist homepage to a taxonomy', async () => {
    await expect(
      service.verifyAndPersist({
        url: 'https://www.securityweek.com/',
        role: SourceRole.SPECIALIST,
        technologyInterestId: 'dokploy-taxonomy',
      }),
    ).rejects.toThrow('taxonomy-specific specialist candidate must expose a scoped');
    expect(discoveryService.discoverEntryPoints).not.toHaveBeenCalled();
  });

  it.each([
    'https://www.securityweek.com/blog',
    'https://www.securityweek.com/security',
    'https://www.securityweek.com/search?q=angular',
  ])('does not attach an unscoped specialist publication entry point: %s', async (url) => {
    await expect(
      service.verifyAndPersist({
        url,
        role: SourceRole.SPECIALIST,
        technologyInterestId: 'angular-taxonomy',
      }),
    ).rejects.toThrow('verified, technology-scoped');
    expect(discoveryService.discoverEntryPoints).not.toHaveBeenCalled();
  });

  it('uses the original scoped proposal when an existing candidate URL is already broad', async () => {
    discoveryService.discoverEntryPoints.mockResolvedValueOnce({
      success: true,
      method: WebDiscoveryMethod.CHEERIO,
      entryUrls: [
        'https://securityweek.com/blog/tag/angular/article-one',
        'https://securityweek.com/blog/tag/angular/article-two',
      ],
    });

    const result = await service.verifyAndPersist({
      url: 'https://securityweek.com/blog',
      proposedConfig: { originalProposedUrl: 'https://securityweek.com/blog/tag/angular' },
      technologyInterestId: 'angular-taxonomy',
    });

    expect(result.normalizedUrl).toBe('https://securityweek.com/blog/tag/angular');
  });

  it('rejects a taxonomy feed when its entries do not establish the proposed scope', async () => {
    discoveryService.discoverEntryPoints.mockResolvedValueOnce({
      success: true,
      method: WebDiscoveryMethod.RSS,
      feedUrl: 'https://securityweek.com/feed.xml',
      entryUrls: ['https://securityweek.com/blog/tag/react/article-one'],
    });

    await expect(
      service.verifyAndPersist({
        url: 'https://securityweek.com/feed.xml',
        proposedConfig: { originalProposedUrl: 'https://securityweek.com/blog/tag/angular' },
        technologyInterestId: 'angular-taxonomy',
      }),
    ).rejects.toThrow('did not contain any article URLs owned by the submitted publication');
    expect(candidateRepo.create).not.toHaveBeenCalled();
  });

  it('accepts a scoped RSS feed when entries belong to its parent publication section', async () => {
    extractionService.extract.mockReturnValue({
      success: true,
      isArticle: true,
      title: 'TypeScript article',
    });
    discoveryService.discoverEntryPoints.mockResolvedValueOnce({
      success: true,
      method: WebDiscoveryMethod.RSS,
      feedUrl: 'https://devblogs.microsoft.com/typescript/feed/',
      entryUrls: ['https://devblogs.microsoft.com/typescript/type-narrowing-improvements'],
    });

    await expect(
      service.verifyAndPersist({
        url: 'https://devblogs.microsoft.com/typescript/feed/',
        technologyInterestId: 'typescript-taxonomy',
      }),
    ).resolves.toMatchObject({ status: SourceCandidateStatus.VERIFIED });
  });

  it('accepts a technology feed redirect to its scoped parent section', async () => {
    extractionService.extract.mockReturnValue({
      success: true,
      isArticle: true,
      title: 'Blog article',
    });
    discoveryService.discoverEntryPoints.mockResolvedValueOnce({
      success: true,
      method: WebDiscoveryMethod.RSS,
      feedUrl: 'https://example.com/blog/feed',
      entryUrls: ['https://example.com/blog/article-one'],
    });
    httpService.request.mockImplementation(async ({ url }: { url: string }) => ({
      status: 200,
      data: '<article>technical article</article>',
      url: url === 'https://example.com/blog/feed' ? 'https://example.com/blog/' : url,
    }));

    await expect(
      service.verifyAndPersist({
        url: 'https://example.com/blog/feed',
        origin: SourceDiscoveryOrigin.TECHNOLOGY,
        technologyInterestId: 'technology-taxonomy',
      }),
    ).resolves.toMatchObject({
      status: SourceCandidateStatus.VERIFIED,
      normalizedUrl: 'https://example.com/blog',
    });
  });

  it('rejects a scoped RSS feed entry outside its parent publication section', async () => {
    discoveryService.discoverEntryPoints.mockResolvedValueOnce({
      success: true,
      method: WebDiscoveryMethod.RSS,
      feedUrl: 'https://devblogs.microsoft.com/typescript/feed/',
      entryUrls: ['https://devblogs.microsoft.com/unrelated/article'],
    });

    await expect(
      service.verifyAndPersist({
        url: 'https://devblogs.microsoft.com/typescript/feed/',
        technologyInterestId: 'typescript-taxonomy',
      }),
    ).rejects.toThrow('did not contain any article URLs owned by the submitted publication');
  });

  it('rejects external-host entries from a scoped RSS feed', async () => {
    discoveryService.discoverEntryPoints.mockResolvedValueOnce({
      success: true,
      method: WebDiscoveryMethod.RSS,
      feedUrl: 'https://devblogs.microsoft.com/typescript/feed/',
      entryUrls: ['https://external.example/typescript/article'],
    });

    await expect(
      service.verifyAndPersist({
        url: 'https://devblogs.microsoft.com/typescript/feed/',
        technologyInterestId: 'typescript-taxonomy',
      }),
    ).rejects.toThrow('did not contain any article URLs owned by the submitted publication');
  });

  it.each([
    ['https://netflixtechblog.com/feed', 'https://netflixtechblog.com/engineering/article-one'],
    ['https://example.com/blog', 'https://example.com/articles/article-two'],
  ])(
    'accepts an interest editorial feed or blog despite a different article path: %s',
    async (url, articleUrl) => {
      extractionService.extract.mockReturnValue({
        success: true,
        isArticle: true,
        title: 'Editorial article',
      });
      discoveryService.discoverEntryPoints.mockResolvedValueOnce({
        success: true,
        method: WebDiscoveryMethod.RSS,
        feedUrl: url,
        entryUrls: [articleUrl],
      });

      await expect(
        service.verifyAndPersist({
          url,
          origin: SourceDiscoveryOrigin.INTEREST,
          technologyInterestId: 'interest-taxonomy',
        }),
      ).resolves.toMatchObject({ status: SourceCandidateStatus.VERIFIED });
    },
  );

  it('keeps technology-origin root feed entries scoped to the proposed feed section', async () => {
    discoveryService.discoverEntryPoints.mockResolvedValueOnce({
      success: true,
      method: WebDiscoveryMethod.RSS,
      feedUrl: 'https://netflixtechblog.com/feed',
      entryUrls: ['https://netflixtechblog.com/unrelated/article'],
    });

    await expect(
      service.verifyAndPersist({
        url: 'https://netflixtechblog.com/feed',
        origin: SourceDiscoveryOrigin.TECHNOLOGY,
        technologyInterestId: 'technology-taxonomy',
      }),
    ).rejects.toThrow('did not contain any article URLs owned by the submitted publication');
  });

  it.each([
    'terms-of-service',
    'agreement',
    'legal',
    'privacy-policy',
    'policy',
    'cookie-settings',
  ])('rejects a %s policy URL before discovery or article probes', async (path) => {
    await expect(service.verifyAndPersist({ url: `https://example.com/${path}` })).rejects.toThrow(
      'Legal, agreement, privacy, policy, and cookie pages',
    );

    expect(discoveryService.discoverEntryPoints).not.toHaveBeenCalled();
    expect(httpService.request).not.toHaveBeenCalled();
    expect(candidateRepo.create).not.toHaveBeenCalled();
  });

  it('rejects a listing when none of its discovered links are real articles', async () => {
    extractionService.extract.mockReturnValue({ success: true, isArticle: false });

    await expect(
      service.verifyAndPersist({ url: 'https://example.com/engineering' }),
    ).rejects.toThrow('at least one reachable technical article link');
    expect(candidateRepo.create).not.toHaveBeenCalled();
  });

  it('uses the detected source type when the proposal expected type is stale', async () => {
    const result = await service.verifyAndPersist({
      url: 'https://example.com/engineering',
      expectedSourceType: SourceType.RSS,
    });

    expect(result.detectedType).toBe(SourceCandidateDetectedType.WEB);
    const createCallback = sourceIdentityService.resolveOrCreate.mock.calls[0][1];
    const manager = {
      create: jest.fn((_entity, value) => value),
      save: jest.fn((_entity, value) => Promise.resolve({ id: 'source-1', ...value })),
    };
    await createCallback(manager, 'https://example.com/engineering');
    expect(manager.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: SourceType.WEB }),
    );
  });

  it('accepts an RSS feed and creates an RSS source', async () => {
    extractionService.extract.mockReturnValue({
      success: true,
      isArticle: true,
      title: 'RSS article',
    });
    discoveryService.discoverEntryPoints.mockResolvedValue({
      success: true,
      method: WebDiscoveryMethod.RSS,
      entryUrls: ['https://example.com/articles/rss-article'],
      feedUrl: 'https://example.com/feed.xml',
    });

    const result = await service.verifyAndPersist({
      url: 'https://example.com/feed.xml',
      expectedSourceType: SourceType.RSS,
    });

    expect(result.detectedType).toBe(SourceCandidateDetectedType.RSS);
    const createCallback = sourceIdentityService.resolveOrCreate.mock.calls[0][1];
    const manager = {
      create: jest.fn((_entity, value) => value),
      save: jest.fn((_entity, value) => Promise.resolve({ id: 'source-1', ...value })),
    };
    await createCallback(manager, 'https://example.com/feed.xml');
    expect(manager.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: SourceType.RSS }),
    );
  });

  it('accepts a non-GitHub Atom feed and creates an Atom source', async () => {
    extractionService.extract.mockReturnValue({
      success: true,
      isArticle: true,
      title: 'Atom article',
    });
    discoveryService.discoverEntryPoints.mockResolvedValue({
      success: true,
      method: WebDiscoveryMethod.ATOM,
      entryUrls: ['https://example.com/articles/atom-article'],
      feedUrl: 'https://example.com/feed.atom',
    });

    const result = await service.verifyAndPersist({
      url: 'https://example.com/feed.atom',
      expectedSourceType: SourceType.ATOM,
    });

    expect(result.detectedType).toBe(SourceCandidateDetectedType.ATOM);
    const createCallback = sourceIdentityService.resolveOrCreate.mock.calls[0][1];
    const manager = {
      create: jest.fn((_entity, value) => value),
      save: jest.fn((_entity, value) => Promise.resolve({ id: 'source-1', ...value })),
    };
    await createCallback(manager, 'https://example.com/feed.atom');
    expect(manager.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: SourceType.ATOM }),
    );
  });

  it('rejects an individual article even when site-wide discovery finds other articles', async () => {
    extractionService.extract
      .mockReturnValueOnce({ success: true, isArticle: true, title: 'Submitted article' })
      .mockReturnValue({ success: true, isArticle: true, title: 'Discovered article' });

    await expect(
      service.verifyAndPersist({ url: 'https://example.com/engineering/submitted-article' }),
    ).rejects.toThrow('not an individual article');
    expect(candidateRepo.create).not.toHaveBeenCalled();
  });

  it.each([
    'https://thehackernews.com/search/label/Angular',
    'https://www.theregister.com/tag/postgresql/',
    'https://www.percona.com/blog/category/postgresql/',
  ])(
    'does not classify a confirmed publication listing as an individual article: %s',
    async (url) => {
      const origin = new URL(url).origin;
      discoveryService.discoverEntryPoints.mockResolvedValueOnce({
        success: true,
        method: WebDiscoveryMethod.CHEERIO,
        entryUrls: [`${origin}/article-one`, `${origin}/article-two`],
      });
      extractionService.extract.mockReturnValue({
        success: true,
        isArticle: true,
        title: 'Listing page extraction is ambiguous',
      });

      await expect(service.verifyAndPersist({ url })).resolves.toMatchObject({
        status: SourceCandidateStatus.VERIFIED,
      });
    },
  );

  it.each([
    'https://example.com/blog/tag/angular/article-one',
    'https://example.com/blog/category/postgresql/article-one',
    'https://example.com/search/label/angular/article-one',
  ])('still rejects an article below a taxonomy listing path: %s', async (url) => {
    extractionService.extract.mockReturnValue({
      success: true,
      isArticle: true,
      title: 'Submitted article',
    });

    await expect(service.verifyAndPersist({ url })).rejects.toThrow('not an individual article');
    expect(candidateRepo.create).not.toHaveBeenCalled();
  });

  it('does not reject a recognized article-section path when extraction signals are ambiguous', async () => {
    extractionService.extract.mockReturnValue({
      success: true,
      isArticle: true,
      title: 'Technical article',
    });

    await expect(
      service.verifyAndPersist({ url: 'https://example.com/blog/' }),
    ).resolves.toMatchObject({ status: SourceCandidateStatus.VERIFIED });
  });

  it.each(['blog', 'list', 'index'])('retains valid %s publication sections', async (section) => {
    extractionService.extract.mockReturnValue({
      success: true,
      isArticle: true,
      title: 'Technical article',
    });

    await expect(
      service.verifyAndPersist({ url: `https://example.com/${section}/` }),
    ).resolves.toMatchObject({ status: SourceCandidateStatus.VERIFIED });
  });

  it('does not convert persistence failures into deterministic candidate rejection', async () => {
    candidateRepo.findOne.mockResolvedValue({
      id: '467522d4-79ae-4d3a-b0ff-7db7fd2e5036',
      normalizedUrl: 'https://example.com/engineering',
      proposedConfig: null,
    });
    sourceIdentityService.resolveOrCreate.mockRejectedValue(new Error('database unavailable'));

    await expect(service.verify('467522d4-79ae-4d3a-b0ff-7db7fd2e5036')).rejects.toThrow(
      'database unavailable',
    );
    expect(candidateRepo.save).not.toHaveBeenCalledWith(
      expect.objectContaining({ status: SourceCandidateStatus.REJECTED }),
    );
  });

  it('does not persist a taxonomy candidate backed only by a disabled equivalent source', async () => {
    sourceIdentityService.resolveOrCreate.mockResolvedValue({
      source: { id: 'disabled-source', enabled: false, status: SourceStatus.DISABLED },
      created: false,
    });

    await expect(
      service.verifyAndPersist({
        url: 'https://example.com/engineering',
        technologyInterestId: 'taxonomy-1',
      }),
    ).rejects.toThrow('cannot back a fetchable candidate');
    expect(candidateRepo.save).not.toHaveBeenCalled();
    expect(coverageRepo.save).not.toHaveBeenCalled();
  });
});
