import { BadRequestException, NotFoundException } from '@nestjs/common';
import { TechnologyInterestKind } from '../../taxonomy/entities/technology-interest.entity';
import { OnboardingService } from './onboarding.service';

describe('OnboardingService', () => {
  const userId = '123e4567-e89b-12d3-a456-426614174000';
  const technology = { kind: TechnologyInterestKind.TECHNOLOGY, name: 'Node.js' };
  const interest = { kind: TechnologyInterestKind.INTEREST, name: 'Security' };
  const dto = { timezone: 'Asia/Tbilisi', technologyInterests: [technology, interest] };

  const userRepo = { findOne: jest.fn(), save: jest.fn((value) => Promise.resolve(value)) };
  const technologyCommand = { createOrReuse: jest.fn(), removeUnselected: jest.fn() };
  const technologyQuery = { findSelectedByUser: jest.fn() };
  const streamQuery = { findSelectedByUser: jest.fn() };
  const cache = { invalidateForUser: jest.fn() };

  let service: OnboardingService;

  beforeEach(() => {
    jest.clearAllMocks();
    technologyCommand.createOrReuse
      .mockResolvedValueOnce({ id: 'technology-id' })
      .mockResolvedValueOnce({ id: 'interest-id' });
    technologyQuery.findSelectedByUser.mockResolvedValue([]);
    streamQuery.findSelectedByUser.mockResolvedValue([]);
    service = new OnboardingService(
      userRepo as any,
      technologyCommand as any,
      technologyQuery as any,
      streamQuery as any,
      cache as any,
    );
  });

  it('requires one technology and one interest', async () => {
    userRepo.findOne.mockResolvedValue({ id: userId });

    await expect(
      service.completeOnboarding(userId, {
        ...dto,
        technologyInterests: [technology],
      } as any),
    ).rejects.toThrow(BadRequestException);
    expect(technologyCommand.createOrReuse).not.toHaveBeenCalled();
  });

  it('saves timezone and taxonomy without stream or level inputs', async () => {
    const user = {
      id: userId,
      timezone: null,
      githubUrl: null,
      level: null,
      onboardingCompletedAt: null,
      emailVerifiedAt: null,
    };
    userRepo.findOne.mockResolvedValue(user);

    const result = await service.completeOnboarding(userId, dto as any);

    expect(result.timezone).toBe('Asia/Tbilisi');
    expect(result.level).toBeNull();
    expect(result.onboardingCompletedAt).toBeInstanceOf(Date);
    expect(technologyCommand.removeUnselected).toHaveBeenCalledWith(userId, [
      'technology-id',
      'interest-id',
    ]);
    expect(cache.invalidateForUser).toHaveBeenCalledWith(userId);
    expect(streamQuery.findSelectedByUser).not.toHaveBeenCalled();
  });

  it('allows onboarding before verification without changing verification state', async () => {
    const user = {
      id: userId,
      timezone: null,
      githubUrl: null,
      onboardingCompletedAt: null,
      emailVerifiedAt: null,
    };
    userRepo.findOne.mockResolvedValue(user);

    await service.completeOnboarding(userId, dto as any);

    expect(user.emailVerifiedAt).toBeNull();
  });

  it('does not unset an existing completion timestamp on repeat', async () => {
    const completedAt = new Date('2026-01-01T00:00:00.000Z');
    const user = {
      id: userId,
      timezone: 'Asia/Tbilisi',
      githubUrl: null,
      onboardingCompletedAt: completedAt,
      emailVerifiedAt: new Date(),
    };
    userRepo.findOne.mockResolvedValue(user);
    technologyQuery.findSelectedByUser.mockResolvedValue([
      { id: 'technology-id' },
      { id: 'interest-id' },
    ]);

    const result = await service.completeOnboarding(userId, dto as any);

    expect(result.onboardingCompletedAt).toBe(completedAt);
    expect(userRepo.save).not.toHaveBeenCalled();
  });

  it('reports an invalid or missing user before changing selections', async () => {
    await expect(service.completeOnboarding('not-a-uuid', dto as any)).rejects.toThrow(
      BadRequestException,
    );
    userRepo.findOne.mockResolvedValue(null);
    await expect(service.completeOnboarding(userId, dto as any)).rejects.toThrow(NotFoundException);
  });
});
