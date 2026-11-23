import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { ContentStream } from '../../taxonomy/entities/content-stream.entity';
import { Digest } from './digest.entity';

@Entity('digest_stream_pages')
@Unique(['digestId', 'streamId'])
export class DigestStreamPage {
  @PrimaryGeneratedColumn('uuid') id: string;

  @Column({ type: 'uuid' }) digestId: string;
  @ManyToOne(() => Digest, (digest) => digest.streamPages, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'digestId' })
  digest: Digest;

  @Column({ type: 'uuid', nullable: true }) streamId: string | null;
  @ManyToOne(() => ContentStream, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'streamId' })
  stream: ContentStream;

  // Immutable labels keep sent pages readable after the selectable stream catalog is retired.
  @Column({ type: 'varchar', length: 120, default: '' }) streamKey: string;

  @Column({ type: 'varchar', length: 255, default: '' }) streamName: string;

  @CreateDateColumn() createdAt: Date;
}
