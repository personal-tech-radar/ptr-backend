import { ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { OnboardingDto } from './onboarding.dto';
import { UpdateProfileDto } from './update-profile.dto';

describe('profile DTO validation', () => {
  it('accepts a clean profile PATCH through the production ValidationPipe', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    });

    const result = await pipe.transform(
      { displayName: 'Jane Doe', timezone: 'UTC', digestSubscribed: false },
      { type: 'body', metatype: UpdateProfileDto, data: '' },
    );

    expect(Object.keys(result)).toEqual([
      'displayName',
      'timezone',
      'githubUrl',
      'digestSubscribed',
    ]);
    expect(result.digestSubscribed).toBe(false);
  });

  it('rejects retired digest settings through the production ValidationPipe', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    });

    try {
      await pipe.transform(
        { dailyDigestEnabled: true },
        { type: 'body', metatype: UpdateProfileDto, data: '' },
      );
      fail('Expected retired digest settings to be rejected');
    } catch (error) {
      const response = (error as { getResponse: () => { message: string[] } }).getResponse();
      expect(response.message).toEqual(
        expect.arrayContaining(['property dailyDigestEnabled should not exist']),
      );
    }
  });

  it('trims and rejects an empty display name', async () => {
    const dto = plainToInstance(UpdateProfileDto, { displayName: '   ' });

    expect(dto.displayName).toBe('');
    await expect(validate(dto)).resolves.not.toHaveLength(0);
  });

  it('accepts JSON booleans and rejects string/null digest subscription values', async () => {
    for (const value of [true, false]) {
      const dto = plainToInstance(UpdateProfileDto, { digestSubscribed: value });
      await expect(validate(dto)).resolves.toHaveLength(0);
      expect(dto.digestSubscribed).toBe(value);
    }
    for (const value of ['false', 'true', null]) {
      await expect(
        validate(plainToInstance(UpdateProfileDto, { digestSubscribed: value })),
      ).resolves.not.toHaveLength(0);
    }
  });

  it('accepts only HTTPS github.com profile URLs and nullable removal', async () => {
    await expect(
      validate(plainToInstance(UpdateProfileDto, { githubUrl: 'https://github.com/openai' })),
    ).resolves.toHaveLength(0);
    await expect(
      validate(plainToInstance(UpdateProfileDto, { githubUrl: 'https://example.com/openai' })),
    ).resolves.not.toHaveLength(0);
    await expect(
      validate(plainToInstance(UpdateProfileDto, { githubUrl: 'http://github.com/openai' })),
    ).resolves.not.toHaveLength(0);
    await expect(
      validate(plainToInstance(UpdateProfileDto, { githubUrl: null })),
    ).resolves.toHaveLength(0);
  });

  it('uses the same GitHub profile rule during onboarding', async () => {
    const base = {
      timezone: 'Asia/Tbilisi',
      technologyInterests: [{ kind: 'technology', name: 'Node.js' }],
    };

    await expect(
      validate(plainToInstance(OnboardingDto, { ...base, githubUrl: 'https://example.com/user' })),
    ).resolves.not.toHaveLength(0);
  });
});
