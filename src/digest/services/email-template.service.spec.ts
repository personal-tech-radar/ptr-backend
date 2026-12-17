import { Test, TestingModule } from '@nestjs/testing';
import { DigestStats } from '../digest.types';
import { DigestEmailItem, EmailTemplateService } from './email-template.service';
import { DigestDirection } from '../entities/digest-item.entity';

const longSummary =
  'This article walks through how a mid-sized engineering team migrated their monolithic ' +
  'order-processing service to an event-driven architecture built on Kafka, covering the ' +
  'rationale behind the change, the phased rollout strategy used to avoid downtime, and the ' +
  'specific consumer-group rebalancing issues they hit along the way. It explains how the ' +
  'team introduced an outbox pattern to keep database writes and event publication consistent, ' +
  'why they chose to keep a thin compatibility shim around the old REST endpoints during the ' +
  'transition, and how they measured the impact on latency and failure isolation once the ' +
  'migration was complete. For anyone responsible for backend architecture or infrastructure, ' +
  'it offers a concrete, decision-by-decision account of trade-offs involved in moving a ' +
  'production system toward asynchronous, event-driven communication.';

const item: DigestEmailItem = {
  title: 'Migrating to event-driven architecture with Kafka',
  sourceName: 'Engineering Blog',
  shortSummary: longSummary,
  trackingUrl: 'https://app.example.com/track/1',
  originalUrl: 'https://example.com/articles/kafka-migration',
  openUrl: 'https://app.example.com/track/1',
  usefulUrl: 'https://app.example.com/action/useful',
  notUsefulUrl: 'https://app.example.com/action/not-useful',
  saveUrl: 'https://app.example.com/action/save',
  matchedInterests: ['distributed systems', 'architecture'],
};

describe('EmailTemplateService', () => {
  let service: EmailTemplateService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [EmailTemplateService],
    }).compile();

    service = module.get(EmailTemplateService);
  });

  describe('renderHtml', () => {
    it('includes the full long description without truncation', () => {
      const html = service.renderHtml('Subject', 'Intro text', [item]);

      expect(html).toContain(longSummary);
      expect(html).toContain(item.title);
      expect(html).toContain(item.sourceName);
      expect(html).toContain(item.originalUrl);
    });

    it('renders a prominent purple full-width radar CTA and visible subject heading', () => {
      const html = service.renderHtml(
        'Daily Digest / 2026.12.08',
        'Intro text',
        [item],
        undefined,
        'https://app.example.com/radar',
      );

      expect(html).toContain('Daily Digest · 2026.12.08');
      expect(html).not.toContain('<h1');
      expect(html).toContain('View all on your radar');
      expect(html).not.toContain('item.position');
      expect(html).not.toContain('>1.</div>');
      expect(html).toContain('font-size:18px');
      expect(html).toContain('display:inline-block');
      expect(html).not.toContain('width:100%');
      expect(html).toContain('background:#C87DBB');
      expect(html).toContain('<footer');
      expect(html).not.toContain('You receive this because');
    });
  });

  describe('renderText', () => {
    it('includes the full long description without truncation', () => {
      const text = service.renderText('Subject', 'Intro text', [item]);

      expect(text).toContain(longSummary);
      expect(text).toContain(item.title);
      expect(text).toContain(item.sourceName);
      expect(text).toContain(item.trackingUrl);
    });
  });

  it('never renders whyItMatters in digest cards', () => {
    const withWhy: DigestEmailItem = { ...item, whyItMatters: 'It matters a lot.' };

    expect(service.renderHtml('Subject', 'Intro text', [withWhy])).not.toContain(
      'It matters a lot.',
    );
    expect(service.renderText('Subject', 'Intro text', [withWhy])).not.toContain(
      'It matters a lot.',
    );
  });

  describe('footer statistics block', () => {
    const stats: DigestStats = {
      windowHours: 24,
      articlesIngested: 12,
      articlesPassedPreanalysis: 5,
      articlesAnalyzed: 4,
      totalArticlesInDb: 500,
      totalSourcesActive: 23,
      feedSourcesActive: 20,
      webSourcesActive: 3,
      sourceCandidatesPending: 7,
      sourcesProcessed: 8,
      publicationsProcessed: 12,
      publicationsIncluded: 4,
      degradedSources: 2,
      disabledSources: 1,
      candidateSources: 14,
    };

    it('renders the feed/web/candidate counts in HTML alongside the existing pipeline stats block', () => {
      const html = service.renderHtml('Subject', 'Intro text', [item], stats);

      expect(html).toContain('23');
      expect(html).toContain('articles collected');
      expect(html).toContain('4');
      expect(html).toContain('articles analyzed');
      expect(html).toContain('selected for your radar');
      expect(html).not.toContain('feed active');
      expect(html).not.toContain('candidates pending');
    });

    it('renders the feed/web/candidate counts in the plain-text variant alongside the existing pipeline stats', () => {
      const text = service.renderText('Subject', 'Intro text', [item], stats);

      expect(text).toContain('Sources: 23/14 active/candidate');
      expect(text).toContain('12 articles collected');
      expect(text).toContain('4 articles analyzed');
      expect(text).toContain('4 selected for your radar');
      expect(text).not.toContain('feed active');
      expect(text).not.toContain('candidates pending');
    });

    it('omits the footer block entirely when no stats are provided', () => {
      const html = service.renderHtml('Subject', 'Intro text', [item]);
      const text = service.renderText('Subject', 'Intro text', [item]);

      expect(html).not.toContain('candidates pending');
      expect(text).not.toContain('candidates pending');
    });
  });

  it('keeps the full subject in the document title and puts the cadence/date under the logo', () => {
    const subject = 'Daily Digest / 2026.12.08 A useful first sentence.';
    const html = service.renderHtml(subject, 'A useful first sentence.', [item]);
    const text = service.renderText(subject, 'A useful first sentence.', [item]);

    expect(html).toContain(`<title>${subject}</title>`);
    expect(html).toContain('Daily Digest · 2026.12.08');
    expect(html).not.toContain('<h1');
    expect(text).toContain(
      'Personal Tech Radar\nDaily Digest · 2026.12.08\n\nA useful first sentence.',
    );
    expect(text).not.toContain(subject);
  });

  it('formats Protect source and technology labels while keeping Discover source identity only', () => {
    const html = service.renderHtml('Daily Digest / 2026.12.12', 'Intro text', [
      { ...item, direction: DigestDirection.DISCOVER, affectedTechnology: 'NestJS' },
      { ...item, direction: DigestDirection.PROTECT, affectedTechnology: 'Express.js' },
    ]);
    const text = service.renderText('Daily Digest / 2026.12.12', 'Intro text', [
      { ...item, direction: DigestDirection.DISCOVER, affectedTechnology: 'NestJS' },
      { ...item, direction: DigestDirection.PROTECT, affectedTechnology: 'Express.js' },
    ]);

    expect(html).toContain('Source: Engineering Blog');
    expect(html).toContain('Technology: Express.js');
    expect(html).not.toContain('Technology: NestJS');
    expect(text).toContain('Engineering Blog');
    expect(text).toContain('Source: Engineering Blog');
    expect(text).toContain('Technology: Express.js');
    expect(text).not.toContain('Technology: NestJS');
  });

  describe('saveUrl rendering (personal digests)', () => {
    const saveUrl = 'https://app.example.com/email-action/opaque-save-action-id';
    const itemWithSaveUrl: DigestEmailItem = { ...item, saveUrl };

    it('renders a "Save for later" link in HTML when saveUrl is present', () => {
      const html = service.renderHtml('Subject', 'Intro text', [itemWithSaveUrl]);

      expect(html).toContain(saveUrl);
      expect(html).toContain('Save');
    });

    it('omits the save link in HTML when saveUrl is not present', () => {
      const html = service.renderHtml('Subject', 'Intro text', [item]);

      expect(html).not.toContain('Save for later');
    });

    it('renders a "Save for later" line in plain text when saveUrl is present', () => {
      const text = service.renderText('Subject', 'Intro text', [itemWithSaveUrl]);

      expect(text).toContain(`Save: ${saveUrl}`);
    });
  });

  describe('daily direction sections', () => {
    it('renders Discover and Protect sections with the radar link', () => {
      const html = service.renderHtml(
        'Daily Brief',
        'Intro text',
        [
          { ...item, direction: DigestDirection.DISCOVER },
          { ...item, title: 'Protect article', direction: DigestDirection.PROTECT },
        ],
        undefined,
        'https://app.example.com/radar',
      );

      expect(html).toContain('Discover');
      expect(html).toContain('Protect');
      expect(html).toContain('https://app.example.com/radar');

      const text = service.renderText(
        'Daily Brief',
        'Intro text',
        [
          { ...item, direction: DigestDirection.DISCOVER },
          { ...item, title: 'Protect article', direction: DigestDirection.PROTECT },
        ],
        undefined,
        'https://app.example.com/radar',
      );
      expect(text).toContain('Discover');
      expect(text).toContain('Protect');
    });

    it('keeps the same portal View all link for weekly direction sections', () => {
      const portalRadarUrl = 'http://localhost:4300/radar';
      const html = service.renderHtml(
        'Weekly Brief',
        'Intro text',
        [
          { ...item, direction: DigestDirection.DISCOVER },
          { ...item, title: 'Protect article', direction: DigestDirection.PROTECT },
        ],
        undefined,
        portalRadarUrl,
      );
      const text = service.renderText(
        'Weekly Brief',
        'Intro text',
        [
          { ...item, direction: DigestDirection.DISCOVER },
          { ...item, title: 'Protect article', direction: DigestDirection.PROTECT },
        ],
        undefined,
        portalRadarUrl,
      );

      expect(html).toContain(`href="${portalRadarUrl}"`);
      expect(html.match(/View all on your radar/g)?.length).toBe(1);
      expect(text).toContain(`View all: ${portalRadarUrl}`);
      expect(html).not.toContain('http://localhost:3300/radar');
      expect(text).not.toContain('http://localhost:3300/radar');
      expect(`${html}\n${text}`).not.toMatch(/\b(?:Explore|Learn|Watch|Legacy)\b/);
    });
  });

  it('renders Protect editorial fields with readable technology and semantic evidence/action lists', () => {
    const protectItem: DigestEmailItem = {
      ...item,
      title: 'Original feed title',
      displayHeadline: 'ExpressJS vulnerability requires an upgrade',
      affectedTechnology: 'Express.js',
      direction: DigestDirection.PROTECT,
      protectContent: {
        summary: 'The issue may allow remote code execution.',
        evidence: ['Remote code execution is described in the source.'],
        actions: ['Upgrade Express.js and rotate credentials.'],
      },
    };

    const html = service.renderHtml('Daily Digest / 2026.12.12', 'Intro text', [protectItem]);
    const text = service.renderText('Daily Digest / 2026.12.12', 'Intro text', [protectItem]);

    expect(html).toContain(protectItem.displayHeadline);
    expect(html).toContain('Technology: Express.js');
    expect(html).toContain(protectItem.protectContent.summary);
    expect(html).not.toContain(protectItem.shortSummary);
    expect(html).not.toContain('Protect</strong><p');
    expect(html).toContain('<ul');
    expect(html).toContain(
      '<li style="margin:4px 0;">Remote code execution is described in the source.</li>',
    );
    expect(html).toContain('<strong>What to do</strong>');
    expect(text).toContain('Technology: Express.js');
    expect(text).toContain('Protect: The issue may allow remote code execution.');
    expect(text).not.toContain(protectItem.shortSummary);
    expect(text).toContain('Evidence: Remote code execution is described in the source.');
    expect(text).toContain('Action: Upgrade Express.js and rotate credentials.');
    expect(text).not.toContain('Original feed title');
  });

  describe('feedback buttons (dropped for personal digests)', () => {
    it('never renders feedback buttons — the markup was removed entirely (decision #4)', () => {
      const html = service.renderHtml('Subject', 'Intro text', [item]);

      expect(html).not.toContain('👍');
      expect(html).not.toContain('👎');
      expect(html).not.toContain('feedback/click');
    });
  });
});
