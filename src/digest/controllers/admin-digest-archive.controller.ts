import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AdministratorAuthGuard } from '../../administrators/guards/administrator-auth.guard';
import { ErrorResponseDto } from '../../common/error/error-response.dto';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import {
  DigestArchiveResponseDto,
  DigestArchiveSummaryDto,
} from '../dto/digest-archive-response.dto';
import { QueryDigestArchiveDto } from '../dto/query-digest-archive.dto';
import { DigestArchiveService } from '../services/digest-archive.service';

@ApiTags('Admin - Digest Archive')
@ApiBearerAuth('administrator-bearer')
@UseGuards(AdministratorAuthGuard)
@Controller('admin/digest-archive')
export class AdminDigestArchiveController {
  constructor(private readonly archiveService: DigestArchiveService) {}

  @Get()
  @ApiOperation({
    summary: 'List immutable sent digest archives',
    description: 'Read-only administrator access to archived sent digest snapshots.',
  })
  @ApiResponse({ status: 200, type: PaginatedResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  findAll(
    @Query() query: QueryDigestArchiveDto,
  ): Promise<PaginatedResponseDto<DigestArchiveSummaryDto>> {
    return this.archiveService.findAllAdmin(query.page, query.limit);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Read one immutable sent digest archive',
    description: 'Returns the original archived email bodies and immutable snapshot payload.',
  })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  @ApiResponse({ status: 200, type: DigestArchiveResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  findOne(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<DigestArchiveResponseDto> {
    return this.archiveService.findOneAdmin(id);
  }
}
