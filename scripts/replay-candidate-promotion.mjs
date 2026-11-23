import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { Queue } from 'bullmq';

const now = Date.now();
const suffix = `${now}`;
const email = `ptr.candidate.replay.${suffix}@example.invalid`;
const userId = randomUUID();
const sourceId = randomUUID();
const candidateId = randomUUID();
const technologyId = randomUUID();
const interestId = randomUUID();
const queueName = 'digest';
const redis = {
  host: process.env.REDIS_HOST || 'redis',
  port: Number(process.env.REDIS_PORT || 6379),
  password: process.env.REDIS_PASSWORD || undefined,
};

const client = new Client({
  host: process.env.DB_HOST || 'postgres',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || 'ptr',
});
const queue = new Queue(queueName, { connection: redis });
const articleIds = [];
const digestIds = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForDigest(periodKey) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const result = await client.query(
      `SELECT id, status, "sentAt" FROM digests WHERE "userId" = $1 AND "periodKey" = $2`,
      [userId, periodKey],
    );
    const digest = result.rows[0];
    if (digest && ['sent', 'failed', 'skipped_empty'].includes(digest.status)) return digest;
    await sleep(1000);
  }
  throw new Error(`Timed out waiting for ${periodKey}`);
}

async function enqueue(name, data, jobId) {
  await queue.add(name, data, { jobId, removeOnComplete: false, removeOnFail: false });
}

async function seedArticle(index, publishedAt) {
  const articleId = randomUUID();
  articleIds.push(articleId);
  await client.query(
    `INSERT INTO articles (id, "sourceId", title, url, "urlHash", "titleHash", author, "publishedAt", "summaryFromFeed", "rawContent", status, "contentExtractionMethod", "contentExtractionConfig", "contentFetchedAt", "publicClickCount", "personalTrackedOpenCount", "deletedAt", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, $8, $9, 'analyzed', 'rss', NULL, $7, 0, 0, NULL, now(), now())`,
    [
      articleId,
      sourceId,
      `Candidate replay article ${index} ${suffix}`,
      `https://candidate-replay.example.invalid/${suffix}/${index}`,
      `candidate-replay-url-${suffix}-${index}`,
      `candidate-replay-title-${suffix}-${index}`,
      publishedAt,
      `A disposable candidate replay publication ${index} about Node.js backend reliability.`,
      `Full content for candidate replay publication ${index}.`,
    ],
  );
  await client.query(
    `INSERT INTO article_analyses (id, "articleId", "preScreenIsRelevant", "preScreenReason", "preScreenAt", "fullAnalysisAt", "shortSummary", "longSummary", "whyItMatters", "practicalValue", tags, "relevanceScore", "qualityScore", "finalScore", "shouldIncludeInDailyDigest", "shouldIncludeInWeeklyDigest", "complexityLevel", "materialType", "urgencyScore", evergreen, "breakingChanges", "releaseData", "securityData", "mainStreamId", "deletedAt", "createdAt", "updatedAt")
     VALUES ($1, $2, true, 'replay', $3, $3, $4, $4, $4, $4, ARRAY['backend'], 90, 90, 90, true, true, NULL, NULL, 50, false, false, NULL, NULL, NULL, NULL, now(), now())`,
    [
      randomUUID(),
      articleId,
      publishedAt,
      `Replay analysis ${index} covers Node.js backend reliability and safe operations.`,
    ],
  );
  await client.query(
    `INSERT INTO article_technology_interests (id, "articleId", "technologyInterestId", "createdAt") VALUES ($1, $2, $3, now()), ($4, $2, $5, now())`,
    [randomUUID(), articleId, technologyId, randomUUID(), interestId],
  );
  return articleId;
}

async function countFactsAndEvidence() {
  const facts = await client.query(
    `SELECT count(*)::int AS count FROM digest_delivery_facts WHERE "userId" = $1`,
    [userId],
  );
  const evidence = await client.query(
    `SELECT count(*)::int AS count FROM source_promotion_evidence WHERE "sourceId" = $1`,
    [sourceId],
  );
  return { facts: facts.rows[0].count, evidence: evidence.rows[0].count };
}

async function cleanup() {
  await client.query('BEGIN');
  try {
    // Delete the user first so digest items/facts and their article links cascade before the
    // source deletes its articles. This keeps the harness safe to rerun on the shared local DB.
    await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    await client.query(`DELETE FROM source_candidates WHERE id = $1`, [candidateId]);
    await client.query(`DELETE FROM sources WHERE id = $1`, [sourceId]);
    await client.query(`DELETE FROM technology_interests WHERE id IN ($1, $2)`, [technologyId, interestId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  await client.connect();
  await client.query('BEGIN');
  await client.query(
    `INSERT INTO users (id, email, "passwordHash", "displayName", timezone, "githubUrl", "emailVerifiedAt", "onboardingCompletedAt", "deletedAt", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, 'Asia/Tbilisi', NULL, now(), now(), NULL, now(), now())`,
    [userId, email, 'replay-not-for-login', 'Candidate replay user'],
  );
  await client.query(
    `INSERT INTO technology_interests (id, kind, name, "normalizedName", aliases, "mergedIntoId", "deletedAt", "createdAt", "updatedAt") VALUES ($1, 'technology', $2, $2, '[]', NULL, NULL, now(), now()), ($3, 'interest', $4, $4, '[]', NULL, NULL, now(), now())`,
    [technologyId, `Candidate Replay Technology ${suffix}`, interestId, `Candidate Replay Interest ${suffix}`],
  );
  await client.query(
    `INSERT INTO user_technology_interests (id, "userId", "technologyInterestId", "createdAt") VALUES ($1, $2, $3, now()), ($4, $2, $5, now())`,
    [randomUUID(), userId, technologyId, randomUUID(), interestId],
  );
  await client.query(
    `INSERT INTO sources (id, name, url, type, category, enabled, status, maturity, "consecutiveFailures", "trustScore", "lastCheckedAt", "lastSuccessfulFetchAt", "lastAttemptAt", "lastError", "processedArticleCount", "canonicalUrl", "feedUrl", "repositoryOwner", "repositoryName", "globalUsefulCount", "globalNotUsefulCount", "globalSavedCount", "globalOpenedCount", "globalInteractionScore", "deletedAt", "createdAt", "updatedAt") VALUES ($1, $2, $3, 'rss', 'node_typescript_nestjs', true, 'candidate', 'candidate', 0, 50, NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, 0, 0, 0, 0, 0, NULL, now(), now())`,
    [sourceId, `Candidate Replay Source ${suffix}`, `https://candidate-replay.example.invalid/${suffix}/feed.xml`],
  );
  await client.query(
    `INSERT INTO source_candidates (id, "normalizedUrl", domain, "seedKey", origin, "submittedByUserId", "technologyInterestId", "contentStreamId", "proposedName", "expectedSourceType", "relevanceReason", status, "detectedType", "proposedConfig", "validationError", "rejectionCode", "activatedSourceId", "lastValidatedAt", "createdAt", "updatedAt") VALUES ($1, $2, 'candidate-replay.example.invalid', NULL, 'seed', $3, $4, NULL, $5, 'rss', 'scheduled promotion replay', 'verified', 'rss', NULL, NULL, NULL, $6, now(), now(), now())`,
    [candidateId, `https://candidate-replay.example.invalid/${suffix}/feed.xml`, userId, technologyId, `Candidate Replay Source ${suffix}`, sourceId],
  );
  await client.query('COMMIT');

  const checks = [];
  for (let index = 1; index <= 3; index++) {
    // Leave a clear gap after the previous successful send. The builder uses the previous
    // sentAt as an exclusive lower bound and the current time as an upper bound.
    if (index > 1) await sleep(2500);
    const publishedAt = new Date(Date.now() - 500);
    await seedArticle(index, publishedAt);
    const periodKey = `daily:candidate-replay-${suffix}-${index}`;
    await enqueue('send-personal-digest', { userId, type: 'daily', periodKey }, `replay-${userId}-${index}`);
    const digest = await waitForDigest(periodKey);
    if (digest.status !== 'sent') throw new Error(`${periodKey} ended ${digest.status}`);
    digestIds.push(digest.id);
    const counts = await countFactsAndEvidence();
    checks.push({ step: index, periodKey, digestId: digest.id, articleId: articleIds[index - 1], ...counts });
  }

  await enqueue('resend-digest', { digestId: digestIds[0] }, `replay-resend-${digestIds[0]}`);
  await sleep(3000);
  const afterResend = await countFactsAndEvidence();

  await enqueue('send-personal-digest', { userId, type: 'daily', periodKey: checks[0].periodKey }, `replay-duplicate-${suffix}`);
  await sleep(3000);
  const afterDuplicate = await countFactsAndEvidence();

  const weeklyKey = `weekly:${new Date().toISOString().slice(0, 10)}`;
  await enqueue('send-personal-digest', { userId, type: 'weekly', periodKey: weeklyKey }, `replay-weekly-${suffix}`);
  const weekly = await waitForDigest(weeklyKey);
  const afterWeekly = await countFactsAndEvidence();

  const response = await fetch('http://backend:3000/admin/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }),
  });
  if (!response.ok) throw new Error(`Admin login failed: ${response.status}`);
  const adminToken = (await response.json()).accessToken;
  const previewResponse = await fetch('http://backend:3000/admin/digests/trigger', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ userId, type: 'daily' }),
  });
  if (!previewResponse.ok) throw new Error(`Preview trigger failed: ${previewResponse.status}`);
  const preview = await previewResponse.json();
  await sleep(5000);
  const afterPreview = await countFactsAndEvidence();
  const mailResponse = await fetch(`http://mail:4000/api/messages?to=${encodeURIComponent(email)}`);
  const mails = mailResponse.ok ? (await mailResponse.json()).data : [];
  const promotionState = await client.query(
    `SELECT s.maturity, c.status FROM sources s JOIN source_candidates c ON c."activatedSourceId" = s.id WHERE s.id = $1`,
    [sourceId],
  );

  if (
    checks.map((item) => item.evidence).join(',') !== '1,2,3' ||
    afterResend.evidence !== 3 ||
    afterDuplicate.evidence !== 3 ||
    afterWeekly.evidence !== 3 ||
    afterPreview.evidence !== 3 ||
    new Set(articleIds).size !== 3 ||
    new Set(digestIds).size !== 3
  ) {
    throw new Error('Promotion replay assertions failed');
  }

  console.log(JSON.stringify({
    userId, email, sourceId, candidateId, articleIds, digestIds,
    checks, resend: afterResend, duplicate: afterDuplicate,
    weekly: { digestId: weekly.id, status: weekly.status, ...afterWeekly },
    preview: { digestId: preview.digestId, ...afterPreview },
    promotionState: promotionState.rows[0],
    mails: mails.map((mail) => ({ id: mail.id, subject: mail.subject, to: mail.to })),
    expected: 'scheduled Daily evidence 1,2,3; resend/duplicate/Weekly/preview promotion evidence unchanged at 3',
  }, null, 2));
  await cleanup();
}

try {
  await main();
} finally {
  await queue.close();
  await client.end().catch(() => undefined);
}
