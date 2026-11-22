import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ContentStream } from '../../taxonomy/entities/content-stream.entity';
import { TechnologyInterest } from '../../taxonomy/entities/technology-interest.entity';
import { SourceDiscoveryOrigin } from './source-candidate.entity';
import { Source } from './source.entity';

@Entity('source_coverages')
@Index('UQ_source_coverages_taxonomy_without_stream', ['sourceId', 'technologyInterestId'], {
  unique: true,
  where: '"contentStreamId" IS NULL',
})
@Index(
  'UQ_source_coverages_taxonomy_with_stream',
  ['sourceId', 'technologyInterestId', 'contentStreamId'],
  { unique: true, where: '"contentStreamId" IS NOT NULL' },
)
export class SourceCoverage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  sourceId: string;

  @ManyToOne(() => Source, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'sourceId' })
  source: Source;

  @Column({ type: 'uuid' })
  technologyInterestId: string;

  @ManyToOne(() => TechnologyInterest, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'technologyInterestId' })
  technologyInterest: TechnologyInterest;

  @Column({ type: 'uuid', nullable: true, default: null })
  contentStreamId: string | null;

  @ManyToOne(() => ContentStream, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'contentStreamId' })
  contentStream: ContentStream | null;

  @Column({ type: 'enum', enum: SourceDiscoveryOrigin })
  origin: SourceDiscoveryOrigin;

  @CreateDateColumn()
  discoveredAt: Date;
}
