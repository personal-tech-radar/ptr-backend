import { toDigestDetailResponseDto } from './digest-response.dto';

describe('digest response DTO', () => {
  it('keeps unknown Candidate provenance nullable for historical items', () => {
    const result = toDigestDetailResponseDto({
      id: 'digest-1',
      userId: null,
      user: null,
      type: 'daily',
      periodStart: new Date('2026-07-31T00:00:00Z'),
      periodEnd: new Date('2026-08-01T00:00:00Z'),
      subject: 'Daily',
      status: 'sent',
      deliveryMode: 'scheduled',
      triggeringAdministratorId: null,
      actualRecipientEmail: null,
      sentAt: null,
      createdAt: new Date('2026-08-01T00:00:00Z'),
      streamPages: [],
      items: [
        {
          id: 'item-1',
          articleId: 'article-1',
          position: 1,
          scoreBreakdown: null,
          direction: null,
          article: {
            id: 'article-1',
            sourceId: 'source-1',
            title: 'Article',
            url: 'https://example.com/article',
            urlHash: 'hash',
            author: null,
            publishedAt: null,
            summaryFromFeed: null,
            status: 'analyzed',
            createdAt: new Date('2026-08-01T00:00:00Z'),
            updatedAt: new Date('2026-08-01T00:00:00Z'),
          },
        },
      ],
    } as any);

    expect(result.items[0].isCandidate).toBeNull();
  });
});
