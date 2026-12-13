import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { DigestDirection } from './digest-item.entity';

// Stores the user-specific direction so feed reads never invoke the AI provider.
@Entity('user_article_directions')
@Index('UQ_user_article_directions_user_article', ['userId', 'articleId'], { unique: true })
export class UserArticleDirection {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid' }) userId: string;
  @Column({ type: 'uuid' }) articleId: string;
  @Column({ type: 'enum', enum: DigestDirection }) direction: DigestDirection;
  @CreateDateColumn() classifiedAt: Date;
}
