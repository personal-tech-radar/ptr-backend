import { Controller, Get, ParseEnumPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AdministratorAuthGuard } from '../guards/administrator-auth.guard';
import { AdminDashboardOverviewDto } from '../dto/admin-dashboard.dto';
import { AdminDashboardService } from '../services/admin-dashboard.service';

@ApiTags('Admin - Dashboard')
@ApiBearerAuth('administrator-bearer')
@UseGuards(AdministratorAuthGuard)
@Controller('admin/dashboard')
export class AdminDashboardController {
  constructor(private readonly dashboard: AdminDashboardService) {}

  @Get('overview')
  @ApiOperation({ summary: 'Get the administrator dashboard overview' })
  @ApiResponse({ status: 200, type: AdminDashboardOverviewDto })
  overview(
    @Query('period', new ParseEnumPipe({ enum: ['allTime', '24h', '7d', '30d'] }))
    period?: 'allTime' | '24h' | '7d' | '30d',
  ): Promise<AdminDashboardOverviewDto> {
    return this.dashboard.overview(period);
  }
}
