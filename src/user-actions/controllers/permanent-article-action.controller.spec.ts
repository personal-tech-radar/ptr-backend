import { Test, type TestingModule } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App as SupertestApp } from 'supertest/types';
import { PermanentArticleActionType } from '../entities/permanent-article-action.entity';
import { PermanentArticleActionService } from '../services/permanent-article-action.service';
import { PermanentArticleActionController } from './permanent-article-action.controller';

describe('PermanentArticleActionController HTTP contract', () => {
  const originalFrontAppUrl = process.env.FRONT_APP_URL;
  const actionService = { execute: jest.fn() };
  let app: INestApplication;

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PermanentArticleActionController],
      providers: [{ provide: PermanentArticleActionService, useValue: actionService }],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    if (originalFrontAppUrl === undefined) delete process.env.FRONT_APP_URL;
    else process.env.FRONT_APP_URL = originalFrontAppUrl;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.FRONT_APP_URL = 'https://app.example.test/';
  });

  it.each(Object.values(PermanentArticleActionType))(
    'redirects a successful %s action with the matching marker',
    async (action) => {
      actionService.execute.mockResolvedValue(action);

      const result = await request(app.getHttpServer() as SupertestApp)
        .get('/email-action/action-id')
        .redirects(0)
        .expect(301);

      expect(result.headers.location).toBe(`https://app.example.test/radar?emailAction=${action}`);
      expect(result.headers['cache-control']).toBe('no-store');
      expect(result.headers['referrer-policy']).toBe('no-referrer');
      expect(result.text).toBe('');
      expect(actionService.execute).toHaveBeenCalledWith('action-id');
    },
  );

  it.each([
    ['unknown action', 'unexpected'],
    ['failed action', new Error('database failure')],
  ])('redirects a %s with the error marker', async (_label, outcome) => {
    if (outcome instanceof Error) actionService.execute.mockRejectedValue(outcome);
    else actionService.execute.mockResolvedValue(outcome);

    const result = await request(app.getHttpServer() as SupertestApp)
      .get('/email-action/bad-action-id')
      .redirects(0)
      .expect(301);

    expect(result.headers.location).toBe('https://app.example.test/radar?emailAction=error');
    expect(result.text).toBe('');
  });

  it.each([
    ['missing', undefined],
    ['relative', '/portal'],
    ['wrong protocol', 'ftp://app.example.test'],
    ['credentials', 'https://user:secret@app.example.test'],
    ['path', 'https://app.example.test/portal'],
    ['query', 'https://app.example.test/?redirect=1'],
    ['fragment', 'https://app.example.test/#radar'],
  ])('returns an empty 503 for %s FRONT_APP_URL before action mutation', async (_label, url) => {
    if (url === undefined) delete process.env.FRONT_APP_URL;
    else process.env.FRONT_APP_URL = url;

    const result = await request(app.getHttpServer() as SupertestApp)
      .get('/email-action/action-id')
      .redirects(0)
      .expect(503);

    expect(result.headers.location).toBeUndefined();
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.headers['referrer-policy']).toBe('no-referrer');
    expect(result.text).toBe('');
    expect(actionService.execute).not.toHaveBeenCalled();
  });

  it('preserves repeat behavior for a valid action link', async () => {
    actionService.execute.mockResolvedValue(PermanentArticleActionType.SAVE);

    await request(app.getHttpServer() as SupertestApp)
      .get('/email-action/reused-id')
      .redirects(0)
      .expect(301);
    await request(app.getHttpServer() as SupertestApp)
      .get('/email-action/reused-id')
      .redirects(0)
      .expect(301);

    expect(actionService.execute).toHaveBeenCalledTimes(2);
  });
});
