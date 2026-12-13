import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Digest, DigestType } from './digest.entity';
import { User } from '../../users/entities/user.entity';

// Immutable fact for one successfully delivered scheduled digest period.
@Entity('digest_delivery_facts')
@Unique(['digestId'])
export class DigestDeliveryFact {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  digestId: string;

  @ManyToOne(() => Digest, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'digestId' })
  digest: Digest;

  @Column({ type: 'uuid' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column({ type: 'enum', enum: DigestType })
  type: DigestType;

  @Column({ type: 'varchar' })
  periodKey: string;

  @Column({ type: 'varchar' })
  targetRecipientEmail: string;

  @Column({ type: 'timestamp' })
  firstSucceededAt: Date;

  @CreateDateColumn()
  createdAt: Date;
}
