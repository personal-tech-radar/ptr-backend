import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { TechnologyInterest } from '../../taxonomy/entities/technology-interest.entity';
import { SourceDiscoveryOrigin } from './source-candidate.entity';
import { Source } from './source.entity';

@Entity('source_coverages')
@Index('UQ_source_coverages_taxonomy', ['sourceId', 'technologyInterestId'], { unique: true })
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

  @Column({ type: 'enum', enum: SourceDiscoveryOrigin })
  origin: SourceDiscoveryOrigin;

  @CreateDateColumn()
  discoveredAt: Date;
}
