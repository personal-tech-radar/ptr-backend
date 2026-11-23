import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Article } from '../../articles/entities/article.entity';
import { Digest } from '../../digest/entities/digest.entity';
import { QueueService } from '../../queue/services/queue.service';
import { Source } from '../../sources/entities/source.entity';
import { User } from '../../users/entities/user.entity';
import { AdminDashboardOverviewDto } from '../dto/admin-dashboard.dto';

@Injectable()
export class AdminDashboardService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Source) private readonly sources: Repository<Source>,
    @InjectRepository(Article) private readonly articles: Repository<Article>,
    @InjectRepository(Digest) private readonly digests: Repository<Digest>,
    private readonly queueService: QueueService,
  ) {}

  async overview(): Promise<AdminDashboardOverviewDto> {
    const [users, sources, articles, digests, queues] = await Promise.all([
      this.users.count(),
      this.sources.count(),
      this.articles.count(),
      this.digests.count(),
      this.queueService.summarizeQueues(),
    ]);
    const failedJobs = Object.values(queues).reduce((sum, counts) => sum + (counts.failed ?? 0), 0);
    return { users, sources, articles, digests, failedJobs, generatedAt: new Date().toISOString() };
  }
}
