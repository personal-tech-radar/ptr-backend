import { QueryRunner } from 'typeorm';
import { InvalidateRepairedAnalyses1797000500000 } from './1797000500000-InvalidateRepairedAnalyses';

describe('InvalidateRepairedAnalyses migration', () => {
  it('only adds and marks the gate, preserving historical analysis fields', async () => {
    const query = jest.fn().mockResolvedValue([]);
    await new InvalidateRepairedAnalyses1797000500000().up({ query } as unknown as QueryRunner);
    const sql = query.mock.calls.map(([statement]) => statement).join('\n');
    expect(sql).toContain('"invalidatedAt"');
    expect(sql).toContain("'repairedAt'");
    expect(sql).not.toContain('"fullAnalysisAt" = NULL');
    expect(sql).not.toContain('"preScreenIsRelevant" = NULL');
  });
});
