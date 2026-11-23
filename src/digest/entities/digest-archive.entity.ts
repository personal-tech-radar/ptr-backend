import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

// Immutable sent-digest snapshots remain readable after the live digest graph is retired.
@Entity('digest_archives')
@Index(['userId', 'sentAt'])
export class DigestArchive {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  digestId: string;

  @Column({ type: 'integer', default: 1 })
  archiveVersion: number;

  @Column({ type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ type: 'varchar', nullable: true })
  userEmail: string | null;

  @Column({ type: 'varchar', nullable: true })
  userDisplayName: string | null;

  @Column({ type: 'varchar' })
  type: string;

  @Column({ type: 'varchar' })
  periodKey: string;

  @Column({ type: 'timestamp' })
  periodStart: Date;

  @Column({ type: 'timestamp' })
  periodEnd: Date;

  @Column({ type: 'text' })
  subject: string;

  @Column({ type: 'text' })
  intro: string;

  @Column({ type: 'text' })
  htmlBody: string;

  @Column({ type: 'text' })
  textBody: string;

  @Column({ type: 'varchar' })
  status: string;

  @Column({ type: 'varchar' })
  deliveryMode: string;

  @Column({ type: 'uuid', nullable: true })
  triggeringAdministratorId: string | null;

  @Column({ type: 'varchar', nullable: true })
  actualRecipientEmail: string | null;

  @Column({ type: 'timestamp', nullable: true })
  sentAt: Date | null;

  @Column({ type: 'jsonb', nullable: true })
  buildDebug: Record<string, unknown> | null;

  @Column({ type: 'jsonb', nullable: true })
  statisticsSnapshot: Record<string, unknown> | null;

  @Column({ type: 'jsonb' })
  items: Record<string, unknown>[];

  @Column({ type: 'jsonb' })
  streamPages: Record<string, unknown>[];

  @CreateDateColumn()
  archivedAt: Date;
}
