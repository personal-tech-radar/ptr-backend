import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { Digest } from '../../digest/entities/digest.entity';
import { TechnologyInterest } from '../../taxonomy/entities/technology-interest.entity';
import { Source } from './source.entity';
import { SourceEvidenceProvenance } from './source-promotion-evidence.entity';

@Entity('source_taxonomy_observations')
@Unique(['sourceId', 'technologyInterestId'])
export class SourceTaxonomyObservation {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid' }) sourceId: string;
  @ManyToOne(() => Source, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'sourceId' })
  source: Source;
  @Column({ type: 'uuid' }) technologyInterestId: string;
  @ManyToOne(() => TechnologyInterest, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'technologyInterestId' })
  technologyInterest: TechnologyInterest;
  @Column({ type: 'uuid' }) firstDigestId: string;
  @ManyToOne(() => Digest, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'firstDigestId' })
  firstDigest: Digest;
  @Column({ type: 'int', default: 1 }) observationCount: number;
  @Column({ type: 'enum', enum: SourceEvidenceProvenance }) provenance: SourceEvidenceProvenance;
  @CreateDateColumn() firstObservedAt: Date;
  @UpdateDateColumn() lastObservedAt: Date;
}
