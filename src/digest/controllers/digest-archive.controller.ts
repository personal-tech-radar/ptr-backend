import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { CurrentUserPayload } from '../../auth/interfaces/current-user.interface';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { DigestArchiveService } from '../services/digest-archive.service';
import {
  DigestArchiveResponseDto,
  DigestArchiveSummaryDto,
} from '../dto/digest-archive-response.dto';
import { QueryDigestArchiveDto } from '../dto/query-digest-archive.dto';

@ApiTags('Digest Archive')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
@Controller('digest-archive')
export class DigestArchiveController {
  constructor(private readonly archiveService: DigestArchiveService) {}

  @Get()
  @ApiOperation({ summary: 'List immutable sent digest archives for the authenticated user' })
  @ApiResponse({ status: 200, type: PaginatedResponseDto })
  findAll(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: QueryDigestArchiveDto,
  ): Promise<PaginatedResponseDto<DigestArchiveSummaryDto>> {
    return this.archiveService.findAll(user, query.page, query.limit);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Read one immutable sent digest archive' })
  @ApiNotFoundResponse()
  @ApiResponse({ status: 200, type: DigestArchiveResponseDto })
  findOne(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: CurrentUserPayload,
  ): Promise<DigestArchiveResponseDto> {
    return this.archiveService.findOne(id, user);
  }
}
