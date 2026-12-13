import { Injectable } from '@nestjs/common';
import { RedisService } from '../../common/redis/redis.service';

@Injectable()
export class FeedCacheVersionService {
  constructor(private readonly redisService: RedisService) {}

  async getUserVersion(userId: string): Promise<number> {
    return Number((await this.redisService.get(this.userKey(userId))) ?? 0);
  }

  async incrementUser(userId: string): Promise<void> {
    await this.redisService.incr(this.userKey(userId));
  }

  private userKey(userId: string): string {
    return `feed-cache-version:user:${userId}`;
  }
}
