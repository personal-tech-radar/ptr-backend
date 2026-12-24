import { Controller, Get, HttpStatus, Logger, Param, Res } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { PermanentArticleActionType } from '../entities/permanent-article-action.entity';
import { PermanentArticleActionService } from '../services/permanent-article-action.service';

@ApiTags('Email Actions')
@Controller('email-action')
export class PermanentArticleActionController {
  private readonly logger = new Logger(PermanentArticleActionController.name);

  constructor(private readonly actionService: PermanentArticleActionService) {}

  @Get(':id')
  @ApiOperation({
    summary: 'Apply a permanent article action from an email',
    description:
      'Public opaque-link endpoint used by digest emails for Save, Useful, and Not useful actions. The UUID identifies the user, article, and action without exposing them. Reusing a valid link keeps the existing action behavior and redirects to the frontend radar with a result marker.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'Permanent opaque email-action UUID' })
  @ApiResponse({
    status: 301,
    description:
      'Empty redirect to the frontend radar with a save, useful, not_useful, or error marker',
  })
  @ApiResponse({
    status: 503,
    description: 'Empty response when FRONT_APP_URL is not a valid portal origin',
  })
  async execute(@Param('id') id: string, @Res() response: Response): Promise<void> {
    response.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    });

    const frontendRadarUrl = this.frontendRadarUrl();
    if (!frontendRadarUrl) {
      this.logger.error(
        'Email action redirect unavailable: FRONT_APP_URL must be an absolute HTTP(S) portal origin',
      );
      response.status(HttpStatus.SERVICE_UNAVAILABLE).send();
      return;
    }

    let marker = 'error';
    try {
      const action = await this.actionService.execute(id);
      if (Object.values(PermanentArticleActionType).includes(action)) {
        marker = action;
      }
    } catch {
      // Invalid, unknown, deleted, and failed actions all use the same safe frontend marker.
    }

    response
      .status(HttpStatus.MOVED_PERMANENTLY)
      .set({ Location: `${frontendRadarUrl}?emailAction=${marker}` })
      .send();
  }

  private frontendRadarUrl(): string | null {
    const configuredUrl = process.env.FRONT_APP_URL;
    if (!configuredUrl || configuredUrl.includes('?') || configuredUrl.includes('#')) return null;

    try {
      const url = new URL(configuredUrl);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        !url.hostname ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash
      ) {
        return null;
      }
      return `${url.origin}/radar`;
    } catch {
      return null;
    }
  }
}
