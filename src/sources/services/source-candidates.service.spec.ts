/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
jest.mock('jsdom', () => ({ JSDOM: jest.fn() }));
jest.mock('@mozilla/readability', () => ({ Readability: jest.fn() }));

import {
  SourceCandidateDetectedType,
  SourceCandidateStatus,
  SourceDiscoveryOrigin,
} from '../entities/source-candidate.entity';
import { SourceStatus, SourceType } from '../entities/source.entity';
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
      entryUrls: ['https://example.com/engineering/article-one'],
      articleLinkSelector: 'article a',
    });
    httpService.request.mockResolvedValue({ data: '<article>technical article</article>' });
    extractionService.extract.mockImplementation((_html: string, url: string) => ({
      success: true,
      isArticle: url.endsWith('/article-one'),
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
        contentStreamId: null,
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
    await expect(service.verifyAndPersist({ url: 'https://example.com/' })).rejects.toThrow(
      'article-section listing, not a homepage',
    );
    expect(candidateRepo.create).not.toHaveBeenCalled();
  });

  it('rejects a listing when none of its discovered links are real articles', async () => {
    extractionService.extract.mockReturnValue({ success: true, isArticle: false });

    await expect(
      service.verifyAndPersist({ url: 'https://example.com/engineering' }),
    ).rejects.toThrow('at least one reachable technical article link');
    expect(candidateRepo.create).not.toHaveBeenCalled();
  });

  it('rejects a verified candidate when the detected type differs from the expected type', async () => {
    await expect(
      service.verifyAndPersist({
        url: 'https://example.com/engineering',
        expectedSourceType: SourceType.RSS,
      }),
    ).rejects.toThrow('expected source type: expected rss, detected web');
    expect(candidateRepo.create).not.toHaveBeenCalled();
    expect(sourceIdentityService.resolveOrCreate).not.toHaveBeenCalled();
  });

  it('accepts a GitHub release Atom feed as github_release and creates that source type', async () => {
    extractionService.extract.mockReturnValue({
      success: true,
      isArticle: true,
      title: 'Nest release',
    });
    discoveryService.discoverEntryPoints.mockResolvedValue({
      success: true,
      method: WebDiscoveryMethod.ATOM,
      entryUrls: ['https://github.com/nestjs/nest/releases/tag/v11.0.0'],
      feedUrl: 'https://github.com/nestjs/nest/releases.atom',
    });

    const result = await service.verifyAndPersist({
      url: 'https://github.com/nestjs/nest/releases.atom',
      expectedSourceType: SourceType.GITHUB_RELEASE,
    });

    expect(result).toMatchObject({
      status: SourceCandidateStatus.VERIFIED,
      detectedType: SourceCandidateDetectedType.GITHUB_RELEASE,
    });
    const createCallback = sourceIdentityService.resolveOrCreate.mock.calls[0][1];
    const manager = {
      create: jest.fn((_entity, value) => value),
      save: jest.fn((_entity, value) => Promise.resolve({ id: 'source-1', ...value })),
    };
    await createCallback(manager, 'https://github.com/nestjs/nest/releases.atom');
    expect(manager.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: SourceType.GITHUB_RELEASE }),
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
