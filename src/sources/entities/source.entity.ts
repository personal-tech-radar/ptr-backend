import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum SourceType {
  RSS = 'rss',
  ATOM = 'atom',
  WEB = 'web',
}

export enum SourceRole {
  EDITORIAL = 'editorial',
  SPECIALIST = 'specialist',
  OPERATIONAL = 'operational',
}

export enum SourceDirection {
  DISCOVER = 'discover',
  PROTECT = 'protect',
}

export enum SourceStatus {
  CANDIDATE = 'candidate',
  ACTIVE = 'active',
  DEGRADED = 'degraded',
  DISABLED = 'disabled',
}

export enum SourceMaturity {
  CANDIDATE = 'candidate',
  ACTIVE = 'active',
}

@Entity('sources')
export class Source {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  name: string;

  @Column({ unique: true })
  url: string;

  @Column({ type: 'enum', enum: SourceType })
  type: SourceType;

  // Role controls the default digest direction for machine-oriented sources.
  @Column({ type: 'enum', enum: SourceRole, default: SourceRole.EDITORIAL })
  role: SourceRole;

  @Column({ type: 'jsonb', default: () => '\'["discover","protect"]\'' })
  eligibleDirections: SourceDirection[];

  // Preference guides direction selection without excluding the other eligible direction.
  @Column({ type: 'enum', enum: SourceDirection, nullable: true, default: null })
  preferredDirection: SourceDirection | null;

  @Column({ default: true })
  enabled: boolean;

  @Column({ type: 'enum', enum: SourceStatus, default: SourceStatus.ACTIVE })
  status: SourceStatus;

  // Maturity is independent from operational health and changes only from evidence.
  @Column({ type: 'enum', enum: SourceMaturity, default: SourceMaturity.ACTIVE })
  maturity: SourceMaturity;

  @Column({ type: 'int', default: 0 })
  consecutiveFailures: number;

  @Column({ type: 'decimal', precision: 5, scale: 2, default: 50 })
  trustScore: number;

  @Column({ type: 'timestamp', nullable: true, default: null })
  lastCheckedAt: Date | null;

  @Column({ type: 'timestamp', nullable: true, default: null })
  lastSuccessfulFetchAt: Date | null;

  @Column({ type: 'timestamp', nullable: true, default: null })
  lastAttemptAt: Date | null;

  @Column({ type: 'text', nullable: true, default: null })
  lastError: string | null;

  @Column({ type: 'int', default: 0 })
  processedArticleCount: number;

  @Column({ type: 'varchar', nullable: true, default: null })
  canonicalUrl: string | null;

  @Column({ type: 'varchar', nullable: true, default: null })
  feedUrl: string | null;

  @Column({ type: 'varchar', nullable: true, default: null })
  repositoryOwner: string | null;

  @Column({ type: 'varchar', nullable: true, default: null })
  repositoryName: string | null;

  @Column({ type: 'int', default: 0 })
  globalUsefulCount: number;

  @Column({ type: 'int', default: 0 })
  globalNotUsefulCount: number;

  @Column({ type: 'int', default: 0 })
  globalSavedCount: number;

  @Column({ type: 'int', default: 0 })
  globalOpenedCount: number;

  @Column({ type: 'decimal', precision: 6, scale: 2, default: 0 })
  globalInteractionScore: number;

  @DeleteDateColumn({ type: 'timestamp', nullable: true })
  deletedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
