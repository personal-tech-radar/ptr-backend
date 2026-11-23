import { DigestStreamPageService } from './digest-stream-page.service';
import { PersonalArticleLinkContext } from '../../user-actions/entities/personal-article-link.entity';

 describe('DigestStreamPageService', () => {
  it('renders every stored digest item when the historical stream FK is null', async () => {
    const pageRepo = {
      findOne: jest.fn().mockResolvedValue({
        id: 'page-1',
        digestId: 'digest-1',
        streamId: null,
        streamKey: 'retired-stream',
        streamName: 'Retired stream',
        digest: { userId: 'user-1' },
      }),
    };
    const itemRepo = {
      find: jest.fn().mockResolvedValue([
        { articleId: 'article-1', position: 1, article: { title: 'Historical article' } },
      ]),
    };
    const analysisRepo = {
      find: jest.fn().mockResolvedValue([
        { articleId: 'article-1', shortSummary: 'Saved snapshot summary' },
      ]),
    };
    const articleStreamRepo = { find: jest.fn() };
    const linkService = {
      findOrCreateLinksBatch: jest.fn().mockResolvedValue(new Map([['article-1', 'link-1']])),
    };
    const action = { id: 'action-1' };
    const actionService = {
      findOrCreateBatch: jest.fn().mockResolvedValue(new Map([['article-1', {
        save: action,
        useful: action,
        notUseful: action,
      }]])),
      buildUrl: jest.fn().mockReturnValue('https://example.com/action'),
    };
    const service = new DigestStreamPageService(
      pageRepo as any,
      itemRepo as any,
      analysisRepo as any,
      articleStreamRepo as any,
      linkService as any,
      actionService as any,
    );

    const html = await service.render('page-1');

    expect(html).toContain('Historical article');
    expect(html).toContain('Saved snapshot summary');
    expect(articleStreamRepo.find).not.toHaveBeenCalled();
    expect(linkService.findOrCreateLinksBatch).toHaveBeenCalledWith(
      'user-1',
      ['article-1'],
      PersonalArticleLinkContext.DIGEST_STREAM_PAGE,
    );
  });
});
