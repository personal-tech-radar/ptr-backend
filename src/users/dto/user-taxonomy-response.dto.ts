import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TechnologyInterestResponseDto } from '../../taxonomy/dto/technology-interest-response.dto';

export class UserTaxonomyResponseDto {
  @ApiProperty({ type: [TechnologyInterestResponseDto] })
  technologyInterests: TechnologyInterestResponseDto[];

  @ApiPropertyOptional({ nullable: true, description: 'When onboarding was completed' })
  onboardingCompletedAt: Date | null;
}
