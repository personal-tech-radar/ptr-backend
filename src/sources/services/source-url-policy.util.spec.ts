import { isDisallowedSourcePath } from './source-url-policy.util';

describe('isDisallowedSourcePath', () => {
  it.each([
    '/cookie-settings',
    '/cookies/preferences',
    '/privacy-policy',
    '/terms-of-service',
    '/terms-and-conditions',
    '/legal-notice',
  ])(
    'rejects %s',
    (path) => {
      expect(isDisallowedSourcePath(`https://example.com${path}`)).toBe(true);
    },
  );

  it.each([
    '/blog/policy-engineering',
    '/blog/cookiecutter-release',
    '/articles/security-policy-patterns',
  ])('allows editorial %s', (path) => {
    expect(isDisallowedSourcePath(`https://example.com${path}`)).toBe(false);
  });
});
