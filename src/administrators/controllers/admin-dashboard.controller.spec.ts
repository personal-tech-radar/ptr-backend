import { BadRequestException, ParseEnumPipe } from '@nestjs/common';
import { AdminDashboardController } from './admin-dashboard.controller';

describe('AdminDashboardController', () => {
  it('rejects an unsupported dashboard period with a 400 error', async () => {
    const periodPipe = new ParseEnumPipe({ enum: ['allTime', '24h', '7d', '30d'] });

    await expect(
      periodPipe.transform('bogus', { type: 'query', data: 'period', metatype: String }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('passes a supported dashboard period to the service', async () => {
    const dashboard = { overview: jest.fn().mockResolvedValue({}) };
    const controller = new AdminDashboardController(dashboard as never);

    await controller.overview('7d');

    expect(dashboard.overview).toHaveBeenCalledWith('7d');
  });
});
