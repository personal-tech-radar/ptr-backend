import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Source } from '../../sources/entities/source.entity';

export enum ArticleStatus {
  NEW = 'new',
  DUPLICATE = 'duplicate',
  PENDING_ANALYSIS = 'pending_analysis',
  ANALYZED = 'analyzed',
  REJECTED = 'rejected',
  FAILED = 'failed',
  SKIPPED = 'skipped',
}

export enum ArticleSkipReason {
  MISSING_PUBLICATION_DATE = 'missing_publication_date',
  PUBLICATION_DATE_TOO_OLD = 'publication_date_too_old',
  PUBLICATION_DATE_IN_FUTURE = 'publication_date_in_future',
}

export enum ContentExtractionMethod {
  RSS = 'rss',
  READABILITY = 'readability',
  CHEERIO_SELECTOR = 'cheerio_selector',
  PLAYWRIGHT = 'playwright',
}

// Support the feed's analyzed-article date-window query.
@Entity('articles')
@Index(['publishedAt', 'status'])
export class Article {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  sourceId: string;

  @ManyToOne(() => Source, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'sourceId' })
  source: Source;

  @Column()
  title: string;

  @Column()
  url: string;

  @Column({ unique: true })
  urlHash: string;

  @Column()
  titleHash: string;

  @Column({ type: 'text', nullable: true })
  author: string | null;

  // Publication dates are absolute instants from trusted feed/page metadata.
  @Column({ type: 'timestamptz', nullable: true })
  publishedAt: Date | null;

  @Column({ type: 'text', nullable: true })
  summaryFromFeed: string | null;

  @Column({ type: 'text', nullable: true })
  rawContent: string | null;

  @Column({ type: 'enum', enum: ArticleStatus, default: ArticleStatus.NEW })
  status: ArticleStatus;

  @Column({ type: 'varchar', nullable: true })
  skipReason: ArticleSkipReason | null;

  @Column({
    type: 'enum',
    enum: ContentExtractionMethod,
    default: ContentExtractionMethod.RSS,
  })
  contentExtractionMethod: ContentExtractionMethod;

  @Column({ type: 'jsonb', nullable: true })
  contentExtractionConfig: Record<string, unknown> | null;

  @Column({ type: 'timestamp', nullable: true })
  contentFetchedAt: Date | null;

  @Column({ type: 'integer', default: 0 })
  publicClickCount: number;

  @Column({ type: 'integer', default: 0 })
  personalTrackedOpenCount: number;

  @DeleteDateColumn({ type: 'timestamp', nullable: true })
  deletedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
