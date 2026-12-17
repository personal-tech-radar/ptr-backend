import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { User } from '../entities/user.entity';

export class UserResponseDto {
  @ApiProperty({ example: '123e4567-e89b-12d3-a456-426614174000' })
  id: string;

  @ApiProperty({ example: 'jane.doe@example.com' })
  email: string;

  @ApiProperty({ example: 'Jane Doe' })
  displayName: string;

  @ApiPropertyOptional({
    example: 'Europe/Berlin',
    nullable: true,
    description: 'Browser IANA timezone, null until supplied through onboarding or profile update',
  })
  timezone: string | null;

  @ApiPropertyOptional({ example: 'https://github.com/janedoe', nullable: true })
  githubUrl: string | null;

  @ApiProperty({ description: 'Whether scheduled digest emails are enabled.' })
  digestSubscribed: boolean;

  @ApiPropertyOptional({ nullable: true, description: 'When the email was verified' })
  emailVerifiedAt: Date | null;

  @ApiPropertyOptional({ nullable: true, description: 'When onboarding was completed' })
  onboardingCompletedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

// Never spreads the entity directly — passwordHash must never leak into a response.
export function toUserResponseDto(user: User): UserResponseDto {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    timezone: user.timezone,
    githubUrl: user.githubUrl,
    digestSubscribed: user.digestSubscribed ?? true,
    emailVerifiedAt: user.emailVerifiedAt,
    onboardingCompletedAt: user.onboardingCompletedAt,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}
