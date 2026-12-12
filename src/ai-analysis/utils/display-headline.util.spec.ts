import { safeDisplayHeadline } from './display-headline.util';

describe('safeDisplayHeadline', () => {
  it('replaces a technology-only version headline with a grounded technology update', () => {
    expect(safeDisplayHeadline('Angular 20.0.0', 'Angular 20.0.0', 'Angular')).toBe(
      'Angular update',
    );
  });

  it('rejects a versioned changelog list without inventing a consequence', () => {
    expect(
      safeDisplayHeadline(
        'Dokploy v0.9.4 — dependency, UI, docs updates',
        'Dokploy v0.9.4 — dependency, UI, docs updates',
        'Dokploy',
      ),
    ).toBe('Dokploy update');
  });

  it('keeps a grounded outcome-oriented technology headline', () => {
    expect(
      safeDisplayHeadline('Angular 20 improves server-side rendering', 'Angular 20.0.0', 'Angular'),
    ).toBe('Angular 20 improves server-side rendering');
  });

  it('uses a source title only when it is already human-readable', () => {
    expect(safeDisplayHeadline('', 'Kubernetes adds graceful node shutdowns', 'Kubernetes')).toBe(
      'Kubernetes adds graceful node shutdowns',
    );
  });
});
