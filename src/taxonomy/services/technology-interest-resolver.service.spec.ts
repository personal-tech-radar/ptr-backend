import { getRepositoryToken } from '@nestjs/typeorm';
import { Test, TestingModule } from '@nestjs/testing';
import { TechnologyInterestResolverService } from './technology-interest-resolver.service';
import { TechnologyInterest, TechnologyInterestKind } from '../entities/technology-interest.entity';

describe('TechnologyInterestResolverService', () => {
  let service: TechnologyInterestResolverService;

  const mockQueryBuilder = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    getOne: jest.fn(),
  };

  const mockRepository = {
    findOne: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    createQueryBuilder: jest.fn(() => mockQueryBuilder),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockQueryBuilder.getOne.mockResolvedValue(null);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TechnologyInterestResolverService,
        { provide: getRepositoryToken(TechnologyInterest), useValue: mockRepository },
      ],
    }).compile();

    service = module.get<TechnologyInterestResolverService>(TechnologyInterestResolverService);
  });

  it('reuses an exact normalizedName match without querying alias/similarity', async () => {
    const existing = {
      id: 'ti-1',
      normalizedName: 'node.js',
      aliases: [],
    } as unknown as TechnologyInterest;
    mockRepository.findOne.mockResolvedValue(existing);

    const result = await service.resolve(TechnologyInterestKind.TECHNOLOGY, 'Node.js');

    expect(result).toEqual({ entity: existing, created: false });
    expect(mockRepository.createQueryBuilder).not.toHaveBeenCalled();
    expect(mockRepository.save).not.toHaveBeenCalled();
  });

  it('reuses an alias match when no exact match exists', async () => {
    mockRepository.findOne.mockResolvedValue(null);
    const aliasMatch = {
      id: 'ti-2',
      normalizedName: 'nodejs',
      aliases: ['node.js'],
    } as TechnologyInterest;
    mockQueryBuilder.getOne.mockResolvedValueOnce(aliasMatch);

    const result = await service.resolve(TechnologyInterestKind.TECHNOLOGY, 'node.js');

    expect(result).toEqual({ entity: aliasMatch, created: false });
    expect(mockRepository.save).not.toHaveBeenCalled();
  });

  it('reuses a similarity match above threshold and appends the input as a new alias', async () => {
    mockRepository.findOne.mockResolvedValue(null);
    const similarityMatch = {
      id: 'ti-3',
      normalizedName: 'nodejs',
      aliases: [],
    } as unknown as TechnologyInterest;
    mockQueryBuilder.getOne
      .mockResolvedValueOnce(null) // alias tier: no match
      .mockResolvedValueOnce(similarityMatch); // similarity tier: match
    mockRepository.save.mockImplementation((entity) => Promise.resolve(entity));

    const result = await service.resolve(TechnologyInterestKind.TECHNOLOGY, 'node js');

    expect(result.created).toBe(false);
    expect(result.entity.aliases).toContain('node js');
    expect(mockRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ aliases: ['node js'] }),
    );
  });

  it('does not duplicate an alias already present on a similarity match', async () => {
    mockRepository.findOne.mockResolvedValue(null);
    const similarityMatch = {
      id: 'ti-3',
      normalizedName: 'nodejs',
      aliases: ['node js'],
    } as unknown as TechnologyInterest;
    mockQueryBuilder.getOne.mockResolvedValueOnce(null).mockResolvedValueOnce(similarityMatch);

    const result = await service.resolve(TechnologyInterestKind.TECHNOLOGY, 'node js');

    expect(result.entity.aliases).toEqual(['node js']);
    expect(mockRepository.save).not.toHaveBeenCalled();
  });

  it('excludes already selected rows from similarity reuse within one onboarding request', async () => {
    mockRepository.findOne.mockResolvedValue(null);
    mockQueryBuilder.getOne.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    const created = {
      id: 'ti-4',
      kind: TechnologyInterestKind.TECHNOLOGY,
      name: 'Distinct technology',
      normalizedName: 'distinct technology',
      aliases: [],
    } as unknown as TechnologyInterest;
    mockRepository.create.mockReturnValue(created);
    mockRepository.save.mockResolvedValue(created);

    await service.resolve(TechnologyInterestKind.TECHNOLOGY, 'Another technology', undefined, [
      'ti-3',
    ]);

    expect(mockQueryBuilder.andWhere).toHaveBeenCalledWith('ti.id NOT IN (:...excludedIds)', {
      excludedIds: ['ti-3'],
    });
    expect(mockRepository.create).toHaveBeenCalled();
  });

  it('creates a new TechnologyInterest when no exact/alias/similarity match is found', async () => {
    mockRepository.findOne.mockResolvedValue(null);
    mockQueryBuilder.getOne.mockResolvedValue(null);
    const created = {
      id: 'ti-4',
      kind: TechnologyInterestKind.INTEREST,
      name: 'Observability',
      normalizedName: 'observability',
      aliases: [],
    } as unknown as TechnologyInterest;
    mockRepository.create.mockReturnValue(created);
    mockRepository.save.mockResolvedValue(created);

    const result = await service.resolve(TechnologyInterestKind.INTEREST, 'Observability');

    expect(result).toEqual({ entity: created, created: true });
    expect(mockRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: TechnologyInterestKind.INTEREST,
        name: 'Observability',
        normalizedName: 'observability',
        aliases: [],
      }),
    );
  });

  describe('resolveExisting', () => {
    it('returns an exact normalizedName match without querying alias/similarity', async () => {
      const existing = {
        id: 'ti-1',
        normalizedName: 'kubernetes',
        aliases: [],
      } as unknown as TechnologyInterest;
      mockRepository.findOne.mockResolvedValue(existing);

      const result = await service.resolveExisting(TechnologyInterestKind.TECHNOLOGY, 'Kubernetes');

      expect(result).toEqual(existing);
      expect(mockRepository.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('returns an alias match when no exact match exists', async () => {
      mockRepository.findOne.mockResolvedValue(null);
      const aliasMatch = {
        id: 'ti-2',
        normalizedName: 'k8s',
        aliases: ['kube'],
      } as TechnologyInterest;
      mockQueryBuilder.getOne.mockResolvedValueOnce(aliasMatch);

      const result = await service.resolveExisting(TechnologyInterestKind.TECHNOLOGY, 'kube');

      expect(result).toEqual(aliasMatch);
    });

    it('returns null on a total miss without creating a taxonomy row', async () => {
      mockRepository.findOne.mockResolvedValue(null);
      mockQueryBuilder.getOne.mockResolvedValue(null);

      const result = await service.resolveExisting(
        TechnologyInterestKind.TECHNOLOGY,
        'brand-new-thing',
      );

      expect(result).toBeNull();
      expect(mockRepository.create).not.toHaveBeenCalled();
      expect(mockRepository.save).not.toHaveBeenCalled();
      expect(mockQueryBuilder.orderBy).toHaveBeenCalled();
    });

    it('maps a close spelling variant through read-only similarity', async () => {
      mockRepository.findOne.mockResolvedValue(null);
      const similarityMatch = {
        id: 'ti-5',
        normalizedName: 'expressjs',
        aliases: [],
      } as unknown as TechnologyInterest;
      mockQueryBuilder.getOne.mockResolvedValueOnce(null).mockResolvedValueOnce(similarityMatch);

      await expect(
        service.resolveExisting(TechnologyInterestKind.TECHNOLOGY, 'ExpressJS'),
      ).resolves.toBe(similarityMatch);
      expect(mockRepository.save).not.toHaveBeenCalled();
    });
  });

  describe('resolveExistingExact', () => {
    it('returns an exact or alias match without running similarity lookup', async () => {
      const existing = {
        id: 'ti-exact',
        normalizedName: 'expressjs',
        aliases: ['express.js'],
      } as unknown as TechnologyInterest;
      mockRepository.findOne.mockResolvedValue(existing);

      await expect(
        service.resolveExistingExact(TechnologyInterestKind.TECHNOLOGY, 'ExpressJS'),
      ).resolves.toBe(existing);
      expect(mockRepository.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('returns null for a close spelling that is not an explicit alias', async () => {
      mockRepository.findOne.mockResolvedValue(null);
      mockQueryBuilder.getOne.mockResolvedValue(null);

      await expect(
        service.resolveExistingExact(TechnologyInterestKind.TECHNOLOGY, 'Express.js'),
      ).resolves.toBeNull();
      expect(mockQueryBuilder.orderBy).not.toHaveBeenCalled();
    });
  });
});
