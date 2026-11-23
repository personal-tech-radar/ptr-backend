import { FeedCacheVersionService } from './feed-cache-version.service';

describe('FeedCacheVersionService', () => {
  it('tracks only per-user feed versions', async () => {
    const redis = { get: jest.fn().mockResolvedValue('2'), incr: jest.fn() };
    const service = new FeedCacheVersionService(redis as never);
    await expect(service.getUserVersion('user-1')).resolves.toBe(2);
    await service.incrementUser('user-1');
    expect(redis.incr).toHaveBeenCalledWith('feed-cache-version:user:user-1');
  });
});
