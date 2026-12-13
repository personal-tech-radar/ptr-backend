import { randomUUID } from 'node:crypto';
import { Client } from 'pg';

const suffix = Date.now().toString();
const sourceId = randomUUID();
const articleId = randomUUID();
const analysisId = randomUUID();
const baseUrl = process.env.PTR_BASE_URL || 'http://localhost:3000';
const email = process.env.ADMIN_EMAIL;
const password = process.env.ADMIN_PASSWORD;
if (!email || !password) throw new Error('ADMIN_EMAIL and ADMIN_PASSWORD are required');

const db = new Client({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
  database: process.env.DB_NAME || 'ptr',
});

async function request(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${path} returned ${response.status}: ${JSON.stringify(body)}`);
  return body;
}

async function main() {
  await db.connect();
  await db.query(
    `INSERT INTO sources (id, name, url, type, category, enabled, status, maturity)
     VALUES ($1, $2, $3, 'rss', 'backend_architecture_infra', true, 'active', 'active')`,
    [sourceId, `Admin article API smoke ${suffix}`, `https://smoke.example.invalid/${suffix}/feed.xml`],
  );
  await db.query(
    `INSERT INTO articles (id, "sourceId", title, url, "urlHash", "titleHash", status, "summaryFromFeed", "rawContent")
     VALUES ($1, $2, $3, $4, $5, $6, 'analyzed', $7, $8)`,
    [
      articleId,
      sourceId,
      `Admin article API smoke ${suffix}`,
      `https://smoke.example.invalid/${suffix}/article`,
      `admin-api-smoke-url-${suffix}`,
      `admin-api-smoke-title-${suffix}`,
      'A deterministic analyzed article fixture for the administrator API.',
      'Stored analyzed article content for the administrator API smoke check.',
    ],
  );
  await db.query(
    `INSERT INTO article_analyses
      (id, "articleId", "preScreenIsRelevant", "preScreenReason", "preScreenAt", "fullAnalysisAt",
       "shortSummary", "longSummary", "whyItMatters", "practicalValue", tags, "relevanceScore",
       "qualityScore", "finalScore", "shouldIncludeInDailyDigest", "shouldIncludeInWeeklyDigest",
       "urgencyScore", evergreen, "breakingChanges")
     VALUES ($1, $2, true, 'deterministic smoke fixture', now(), now(), $3, $4, $5, $6,
       ARRAY['backend', 'reliability'], 91, 88, 89.8, true, true, 42, true, false)`,
    [
      analysisId,
      articleId,
      'A nonempty deterministic summary for API verification.',
      'A nonempty deterministic long summary for API verification.',
      'A nonempty reason this fixture matters.',
      'A nonempty practical value for this fixture.',
    ],
  );

  const login = await request('/admin/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const detail = await request(`/admin/articles/${articleId}`, { headers });
  const list = await request(`/admin/articles?sourceId=${sourceId}`, { headers });
  const analysis = detail.analysis;
  const expected = ['shortSummary', 'longSummary', 'whyItMatters', 'practicalValue'];
  for (const field of expected) {
    if (typeof analysis?.[field] !== 'string' || analysis[field].trim() === '') {
      throw new Error(`Expected nonempty detail.analysis.${field}`);
    }
  }
  const listed = list.data.find((item) => item.id === articleId);
  if (!listed || listed.qualityScore !== 88 || listed.finalScore !== 89.8) {
    throw new Error('Expected analyzed article scores in admin list response');
  }
  console.log(JSON.stringify({ articleId, detail: 'nonempty analysis fields', list: 'scores present' }));
}

try {
  await main();
} finally {
  await db.query('DELETE FROM articles WHERE id = $1', [articleId]).catch(() => undefined);
  await db.query('DELETE FROM sources WHERE id = $1', [sourceId]).catch(() => undefined);
  await db.end().catch(() => undefined);
}
