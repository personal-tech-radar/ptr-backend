import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Article } from '../../articles/entities/article.entity';
import { Digest } from '../../digest/entities/digest.entity';
import { Source } from './source.entity';

export enum SourceEvidenceProvenance {
  SCHEDULED_DAILY = 'scheduled_daily',
}

@Entity('source_promotion_evidence')
@Unique(['sourceId', 'articleId'])
export class SourcePromotionEvidence {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid' }) sourceId: string;
  @ManyToOne(() => Source, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'sourceId' })
  source: Source;
  @Column({ type: 'uuid' }) articleId: string;
  @ManyToOne(() => Article, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'articleId' })
  article: Article;
  @Column({ type: 'uuid' }) digestId: string;
  @ManyToOne(() => Digest, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'digestId' })
  digest: Digest;
  @Column({ type: 'enum', enum: SourceEvidenceProvenance }) provenance: SourceEvidenceProvenance;
  @CreateDateColumn() observedAt: Date;
}
