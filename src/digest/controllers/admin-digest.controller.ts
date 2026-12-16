import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AdministratorAuthGuard } from '../../administrators/guards/administrator-auth.guard';
import { CurrentAdmin } from '../../administrators/decorators/current-administrator.decorator';
import type { CurrentAdministrator } from '../../administrators/interfaces/current-administrator.interface';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { ErrorResponseDto } from '../../common/error/error-response.dto';
import { AdminQueryDigestDto } from '../dto/admin-query-digest.dto';
import {
  DigestDetailResponseDto,
  DigestResponseDto,
  toDigestDetailResponseDto,
} from '../dto/digest-response.dto';
import { DigestQueryService } from '../services/digest-query.service';
import { QueueService } from '../../queue/services/queue.service';
import { TriggerDigestDto } from '../dto/digest-response.dto';
import { DigestBootstrapService } from '../services/digest-bootstrap.service';
import {
  AdminSendDailyDigestDto,
  AdminSendDailyRevisionDigestDto,
} from '../dto/admin-send-daily-digest.dto';
import { AdminDigestDeliveryService } from '../services/admin-digest-delivery.service';
import { AdminDigestReplayService } from '../services/admin-digest-replay.service';
import type { AdminDatedTriggerResult } from '../services/admin-digest-replay.service';
import { AdminReplayDailyDigestDto, AdminReplayDigestDto } from '../dto/admin-replay-digest.dto';

@ApiTags('Admin - Digests')
@ApiBearerAuth('administrator-bearer')
@ApiBadRequestResponse({ type: ErrorResponseDto })
@UseGuards(AdministratorAuthGuard)
@Controller('admin/digests')
export class AdminDigestController {
  constructor(
    private readonly digestQueryService: DigestQueryService,
    private readonly queueService: QueueService,
    private readonly digestBootstrapService: DigestBootstrapService,
    private readonly adminDigestDeliveryService: AdminDigestDeliveryService,
    private readonly adminDigestReplayService: AdminDigestReplayService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List digests with pagination and filtering',
    description:
      'Returns scheduled and administrator-preview digest records, statuses, periods, recipients, delivery mode, with pagination and operational filters.',
  })
  @ApiResponse({ status: 200, type: PaginatedResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  findAll(@Query() query: AdminQueryDigestDto): Promise<PaginatedResponseDto<DigestResponseDto>> {
    return this.digestQueryService.findAll(query);
  }

  @Post('replay-daily')
  @ApiOperation({
    summary: 'Preview and send one dated Daily Digest to this administrator',
    description:
      'Builds the exact local-calendar day for the target user, including an explicit empty preview when applicable, and queues delivery only to the authenticated administrator. The date must be real and not future in the target user timezone.',
  })
  @ApiResponse({ status: 201, description: 'Daily preview stored and delivery queued' })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  async replayDaily(
    @Body() dto: AdminReplayDailyDigestDto,
    @CurrentAdmin() administrator: CurrentAdministrator,
  ) {
    return this.adminDigestReplayService.replayDaily(
      dto.userId,
      dto.date,
      administrator.id,
      administrator.email,
    );
  }

  @Post('replay-workweek')
  @ApiOperation({
    summary: 'Replay a completed workweek to this administrator',
    description:
      'Builds exact local-calendar Daily previews for Monday through Friday and a Friday Weekly preview from those five snapshots. All six messages are addressed only to the authenticated administrator and never create scheduled delivery facts.',
  })
  @ApiResponse({ status: 201, description: 'Workweek previews stored and delivery queued' })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  async replayWorkweek(
    @Body() dto: AdminReplayDigestDto,
    @CurrentAdmin() administrator: CurrentAdministrator,
  ) {
    return this.adminDigestReplayService.replayWorkweek(
      dto.userId,
      dto.friday,
      administrator.id,
      administrator.email,
    );
  }

  @Post('send-daily')
  @ApiOperation({
    summary: 'Send one scheduled Daily Digest to an eligible user',
    description:
      'Builds the normal scheduled Daily Digest for the selected user and period, sends it only to that user, and records the scheduled delivery fact. It does not enqueue scheduler or preview work.',
  })
  @ApiResponse({ status: 201, description: 'Daily Digest sent or skipped because it was empty' })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  sendDaily(@Body() dto: AdminSendDailyDigestDto) {
    return this.adminDigestDeliveryService.sendDaily(dto.userId, dto.periodKey);
  }

  @Post('send-daily-revision')
  @ApiOperation({
    summary: 'Rebuild and send a changed Daily Digest to one user',
    description:
      'Rebuilds today’s Daily Digest with the current classifier, compares it with the sent scheduled digest, and sends a deterministic non-scheduled revision only when the selection changed.',
  })
  @ApiResponse({ status: 201, description: 'Revision sent or skipped as empty/unchanged' })
  @ApiResponse({ status: 400, type: ErrorResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 409, type: ErrorResponseDto })
  sendDailyRevision(@Body() dto: AdminSendDailyRevisionDigestDto) {
    return this.adminDigestDeliveryService.sendDailyRevision(
      dto.userId,
      dto.periodKey,
      dto.previewOnly ?? false,
    );
  }

  @Post('trigger')
  @ApiOperation({
    summary: 'Build a target-user digest preview and deliver it to this administrator',
    description:
      'Builds content using the target user’s profile, stores it as an administrator preview, and queues delivery to the authenticated administrator. It is never sent to the target user and does not advance scheduled daily or weekly delivery periods.',
  })
  @ApiResponse({ status: 201, description: 'Administrator preview stored and delivery queued' })
  async trigger(
    @Body() dto: TriggerDigestDto,
    @CurrentAdmin() administrator: CurrentAdministrator,
  ): Promise<{ accepted: true; digestId: string } | AdminDatedTriggerResult> {
    if (dto.date) {
      return this.adminDigestReplayService.triggerDated(
        dto.userId,
        dto.type,
        dto.date,
        administrator.id,
        administrator.email,
      );
    }
    const digest = await this.digestBootstrapService.buildAdministratorPreview(
      dto.userId,
      dto.type,
      administrator.id,
      administrator.email,
    );
    await this.queueService.addResendDigestJob(digest.id);
    return { accepted: true, digestId: digest.id };
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get a single digest with its items',
    description:
      'Returns the stored digest snapshot, selected article items, period, delivery state, statistics, and preview metadata when applicable.',
  })
  @ApiResponse({ status: 200, type: DigestDetailResponseDto })
  @ApiResponse({ status: 401, type: ErrorResponseDto })
  @ApiResponse({ status: 403, type: ErrorResponseDto })
  @ApiResponse({ status: 404, type: ErrorResponseDto })
  async findOne(@Param('id') id: string): Promise<DigestDetailResponseDto> {
    const digest = await this.digestQueryService.findByIdWithItems(id);
    return toDigestDetailResponseDto(digest);
  }

  @Post(':id/resend')
  @ApiOperation({
    summary: 'Resend a stored digest',
    description:
      'Queues delivery of the already generated digest using its stored recipient, content, action identifiers, and scheduled-or-preview mode. Content is not regenerated and period state is not shifted.',
  })
  @ApiResponse({ status: 201, description: 'Stored digest delivery queued' })
  @ApiResponse({ status: 404, type: ErrorResponseDto, description: 'Digest not found' })
  async resend(@Param('id') id: string): Promise<{ accepted: true }> {
    await this.digestQueryService.findById(id);
    await this.queueService.addResendDigestJob(id);
    return { accepted: true };
  }
}
