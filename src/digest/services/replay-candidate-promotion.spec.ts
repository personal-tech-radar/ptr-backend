import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('candidate promotion replay harness contract', () => {
  const script = readFileSync(
    resolve(__dirname, '../../../scripts/replay-candidate-promotion.mjs'),
    'utf8',
  );

  it('seeds only current-schema columns and uses parseable daily period keys', () => {
    expect(script).not.toContain('"mainStreamId"');
    expect(script).not.toContain('"contentStreamId"');
    expect(script).toContain(`'{"method":"rss"}'`);
    expect(script).toContain('const periodKey = `daily:${periodDate}`');
    expect(script).toContain('activeSourceId');
    expect(script).toContain("'active', 'active'");
    expect(script).toContain('sourceIds');
    expect(script).toContain('multi-source daily digest');
    expect(script).toContain('DELETE FROM sources WHERE id IN ($1, $2)');
  });

  it('keeps job and eligibility evidence in timeout diagnostics', () => {
    expect(script).toContain('failedReason');
    expect(script).toContain('emailVerified');
    expect(script).toContain('onboarded');
    expect(script).toContain('matchingCandidates');
    expect(script).toContain('Replay fixture is absent from candidate SQL before enqueue');
    expect(script).toContain('current_database()');
    expect(script).toContain('databaseNow');
    expect(script).toContain('clock_timestamp() - interval \'10 seconds\'');
    expect(script).toContain("to_char(clock_timestamp() - interval '10 seconds'");
    expect(script).toContain('::timestamptz');
    expect(script).toContain(`AT TIME ZONE 'UTC'`);
    expect(script).not.toContain('TIMESTAMP WITHOUT TIME ZONE');
    expect(script).toContain('previous scheduled delivery');
    expect(script).toContain('JOIN article_analyses aa ON aa."articleId" = a.id');
    expect(script).toContain('aa."fullAnalysisAt" IS NOT NULL');
    expect(script).toContain('articleExists');
    expect(script).toContain('sourceMatches');
    expect(script).toContain('beforeDatabaseNow');
    expect(script).toContain('analysisComplete');
  });

  it('fails closed on mail, promotion, digest-shape, and cleanup mismatches', () => {
    expect(script).toContain('Replay preflight failed: backend worker is unavailable');
    expect(script).toContain('queue.getWorkersCount()');
    expect(script).toContain('no BullMQ workers are registered');
    expect(script).toContain('Mock mail query failed');
    expect(script).toContain('mails.length !== 6');
    expect(script).toContain("promotionState.rows[0]?.maturity !== 'active'");
    expect(script).toContain("promotionState.rows[0]?.status !== 'active'");
    expect(script).toContain('dailyShapes.some');
    expect(script).toContain('waitForDigestStatus(preview.digestId)');
    expect(script).toContain('previewShape?.status !== \'sent\'');
    expect(script).toContain('new AggregateError([primaryError, cleanupError]');
    expect(script).not.toContain('cleanup().catch((error) => console.error');
  });
});
