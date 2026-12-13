import { BadRequestException, ParseEnumPipe } from '@nestjs/common';
import { AdminDashboardController, DASHBOARD_PERIOD_VALUES } from './admin-dashboard.controller';

describe('AdminDashboardController', () => {
  it('rejects an unsupported dashboard period with a 400 error', async () => {
    const periodPipe = new ParseEnumPipe(DASHBOARD_PERIOD_VALUES, { optional: true });

    await expect(
      periodPipe.transform('bogus', { type: 'query', data: 'period', metatype: String }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each(['allTime', '24h', '7d', '30d'] as const)(
    'accepts the supported dashboard period %s',
    async (period) => {
      const periodPipe = new ParseEnumPipe(DASHBOARD_PERIOD_VALUES, { optional: true });

      await expect(
        periodPipe.transform(period, { type: 'query', data: 'period', metatype: String }),
      ).resolves.toBe(period);
    },
  );

  it('accepts an omitted dashboard period', async () => {
    const periodPipe = new ParseEnumPipe(DASHBOARD_PERIOD_VALUES, { optional: true });

    await expect(
      periodPipe.transform(undefined, { type: 'query', data: 'period', metatype: String }),
    ).resolves.toBeUndefined();
  });

  it('passes a supported dashboard period to the service', async () => {
    const dashboard = { overview: jest.fn().mockResolvedValue({}) };
    const controller = new AdminDashboardController(dashboard as never);

    await controller.overview('7d');

    expect(dashboard.overview).toHaveBeenCalledWith('7d');
  });
});
