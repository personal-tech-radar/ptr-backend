import { NotFoundException } from '@nestjs/common';
import { DigestArchiveService } from './digest-archive.service';

describe('DigestArchiveService', () => {
  const repo = { findAndCount: jest.fn(), findOne: jest.fn() };
  const service = new DigestArchiveService(repo as never);
  const user = { id: 'user-1' } as any;

  beforeEach(() => jest.clearAllMocks());

  it('lists only the authenticated user archives with pagination', async () => {
    repo.findAndCount.mockResolvedValue([
      [
        {
          id: 'archive-1',
          digestId: 'digest-1',
          archiveVersion: 1,
          type: 'daily',
          periodKey: 'daily:1',
          subject: 'Subject',
          sentAt: new Date(),
          items: [{}],
        },
      ],
      1,
    ]);

    await expect(service.findAll(user, 2, 10)).resolves.toMatchObject({
      meta: { total: 1, page: 2, limit: 10, totalPages: 1 },
      data: [{ id: 'archive-1', itemCount: 1 }],
    });
    expect(repo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-1' }, skip: 10, take: 10 }),
    );
  });

  it('does not expose another user archive', async () => {
    repo.findOne.mockResolvedValue(null);
    await expect(service.findOne('archive-1', user)).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.findOne).toHaveBeenCalledWith({ where: { id: 'archive-1', userId: 'user-1' } });
  });

  it('returns the exact archived payload without mutation', async () => {
    const archive = {
      id: 'archive-1',
      digestId: 'digest-1',
      archiveVersion: 1,
      type: 'daily',
      periodKey: 'daily:1',
      subject: 'Subject',
      sentAt: null,
      items: [{ article: { rawContent: '<bytes>' } }],
      streamPages: [],
    };
    repo.findOne.mockResolvedValue(archive);
    await expect(service.findOne('archive-1', user)).resolves.toMatchObject({
      items: [{ article: { rawContent: '<bytes>' } }],
    });
  });

  it('lists all archives for an authenticated administrator', async () => {
    repo.findAndCount.mockResolvedValue([[{ id: 'archive-1', items: [] }], 1]);

    await expect(service.findAllAdmin(2, 10)).resolves.toMatchObject({
      meta: { total: 1, page: 2, limit: 10, totalPages: 1 },
      data: [{ id: 'archive-1', itemCount: 0 }],
    });
    expect(repo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 10,
        take: 10,
        order: { sentAt: 'DESC', archivedAt: 'DESC' },
      }),
    );
  });

  it('returns the complete original body to an authenticated administrator', async () => {
    const archive = {
      id: 'archive-1',
      digestId: 'digest-1',
      archiveVersion: 1,
      type: 'daily',
      periodKey: 'daily:1',
      subject: 'Subject',
      sentAt: new Date(),
      intro: 'Original intro',
      htmlBody: '<html>original</html>',
      textBody: 'Original text',
      items: [{ article: { rawContent: '<bytes>' } }],
      streamPages: [{ legacy: true }],
    };
    repo.findOne.mockResolvedValue(archive);

    await expect(service.findOneAdmin('archive-1')).resolves.toMatchObject({
      intro: 'Original intro',
      htmlBody: '<html>original</html>',
      textBody: 'Original text',
      items: archive.items,
      streamPages: archive.streamPages,
    });
    expect(repo.findOne).toHaveBeenCalledWith({ where: { id: 'archive-1' } });
  });
});
