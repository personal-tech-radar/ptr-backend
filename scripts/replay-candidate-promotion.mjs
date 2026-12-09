import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { Queue } from 'bullmq';

const now = Date.now();
const suffix = `${now}`;
const email = `ptr.candidate.replay.${suffix}@example.invalid`;
const userId = randomUUID();
const sourceId = randomUUID();
const activeSourceId = randomUUID();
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
const candidateArticleIds = [];
const digestIds = [];
let clientConnected = false;
const backendUrl = process.env.BACKEND_URL || 'http://app:3000';
const mailUrl = process.env.MAIL_URL || 'http://mock-mail:4000';
const PREFLIGHT_TIMEOUT_MS = 5_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function preflight() {
  let healthResponse;
  try {
    healthResponse = await fetch(`${backendUrl}/health`, {
      signal: AbortSignal.timeout(PREFLIGHT_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(
      `Replay preflight failed: backend worker is unavailable at ${backendUrl}/health (${error.message}). Start the ptr-e2e app service before running the replay.`,
    );
  }
  if (!healthResponse.ok) {
    throw new Error(
      `Replay preflight failed: backend worker health returned ${healthResponse.status} at ${backendUrl}/health.`,
    );
  }

  let workerCount;
  try {
    workerCount = await queue.getWorkersCount();
  } catch (error) {
    throw new Error(`Replay preflight failed: cannot inspect digest workers (${error.message}).`);
  }
  if (workerCount < 1) {
    throw new Error(
      `Replay preflight failed: no BullMQ workers are registered for queue ${queueName}. Start the ptr-e2e app service before running the replay.`,
    );
  }
  return { backendUrl, digestWorkers: workerCount };
}

async function waitForDigest(periodKey, jobId) {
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
  const job = await queue.getJob(jobId);
  const jobState = job ? await job.getState() : 'missing';
  const workerCount = await queue.getWorkersCount();
  const eligibility = await client.query(
    `SELECT u."emailVerifiedAt" IS NOT NULL AS "emailVerified", u."onboardingCompletedAt" IS NOT NULL AS "onboarded",
            count(a.id)::int AS "articles", count(aa.id)::int AS "analyses"
       FROM users u
       LEFT JOIN articles a ON a."sourceId" = $2 AND a."deletedAt" IS NULL
       LEFT JOIN article_analyses aa ON aa."articleId" = a.id AND aa."invalidatedAt" IS NULL
      WHERE u.id = $1
      GROUP BY u.id`,
    [userId, sourceId],
  );
  throw new Error(
    `Timed out waiting for ${periodKey}; job=${jobId} state=${jobState} failedReason=${job?.failedReason ?? 'n/a'} workers=${workerCount} eligibility=${JSON.stringify(eligibility.rows[0] ?? null)}`,
  );
}

async function getJobEvidence(jobId) {
  const job = await queue.getJob(jobId);
  if (!job) return { jobId, state: 'missing' };
  return {
    jobId,
    state: await job.getState(),
    failedReason: job.failedReason || null,
    returnValue: job.returnvalue ?? null,
  };
}

async function getReplayEvidence(periodKey) {
  const result = await client.query(
    `SELECT count(*)::int AS "matchingCandidates",
            count(*) FILTER (WHERE a.status = 'analyzed')::int AS "analyzed",
            count(*) FILTER (WHERE aa."fullAnalysisAt" IS NOT NULL AND aa."invalidatedAt" IS NULL)::int AS "fullyAnalyzed",
            min(a."publishedAt") AS "oldestPublishedAt", max(a."publishedAt") AS "newestPublishedAt"
       FROM articles a
       JOIN article_analyses aa ON aa."articleId" = a.id
       JOIN sources s ON s.id = a."sourceId"
      WHERE a."sourceId" = $1 AND a."publishedAt" >= now() - interval '24 hours' AND a."publishedAt" < now()
        AND a."deletedAt" IS NULL AND s."deletedAt" IS NULL
        AND s.type IN ('rss', 'atom', 'web')
        AND aa."fullAnalysisAt" IS NOT NULL AND aa."invalidatedAt" IS NULL
        AND aa."preScreenIsRelevant" = true AND a.status = 'analyzed'`,
    [sourceId],
  );
  return { periodKey, ...result.rows[0] };
}

async function getDatabaseFingerprint() {
  const result = await client.query(
    `SELECT current_database() AS database, current_schema() AS schema,
            current_setting('TimeZone') AS timezone, current_setting('server_version') AS serverVersion,
            now() AS databaseNow`,
  );
  return result.rows[0];
}

async function getReplayPublishedAt() {
  // Return an explicit UTC string so the replay remains correct on both the legacy
  // timestamp-without-time-zone schema and the migrated timestamptz schema. A JS Date passed
  // to the legacy column was serialized by node-postgres in the host's local timezone
  // (Asia/Tbilisi on QA), shifting the fixture four hours into the future in UTC.
  // Keep the fixture comfortably behind PostgreSQL's statement/transaction clock. For steps
  // after the first, also wait until it remains newer than the previous scheduled delivery;
  // this preserves the builder's exclusive previous-sentAt lower bound without relying on host
  // and database clocks being identical.
  for (;;) {
    const latest = await client.query(
      `SELECT "sentAt", clock_timestamp() AS "clockNow",
              ("sentAt" IS NULL OR "sentAt" <= clock_timestamp() - interval '10 seconds') AS ready
         FROM digests
        WHERE "userId" = $1 AND type = 'daily' AND "deliveryMode" = 'scheduled'
        ORDER BY "sentAt" DESC NULLS LAST
        LIMIT 1`,
      [userId],
    );
    if (latest.rows[0]?.ready ?? true) break;
    await sleep(500);
  }
  const result = await client.query(
    `SELECT to_char(clock_timestamp() - interval '10 seconds', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "publishedAt"`,
  );
  return result.rows[0].publishedAt;
}

async function inspectCandidateFixture(articleId, publishedAt) {
  const predicateResult = await client.query(
    `SELECT
       EXISTS (SELECT 1 FROM articles WHERE id = $1) AS "articleExists",
       EXISTS (SELECT 1 FROM articles WHERE id = $1 AND "sourceId" = $2) AS "sourceMatches",
       EXISTS (SELECT 1 FROM articles WHERE id = $1 AND "publishedAt" >= now() - interval '24 hours') AS "within24Hours",
       EXISTS (SELECT 1 FROM articles WHERE id = $1 AND "publishedAt" < now()) AS "beforeDatabaseNow",
       EXISTS (SELECT 1 FROM articles WHERE id = $1 AND "deletedAt" IS NULL) AS "articleNotDeleted",
       EXISTS (SELECT 1 FROM articles WHERE id = $1 AND status = 'analyzed') AS "articleAnalyzed",
       EXISTS (SELECT 1 FROM articles a JOIN sources s ON s.id = a."sourceId"
         WHERE a.id = $1 AND s.type IN ('rss', 'atom', 'web') AND s."deletedAt" IS NULL) AS "sourceEligible",
       EXISTS (SELECT 1 FROM articles a WHERE a.id = $1 AND NOT ((COALESCE(a."contentExtractionConfig"->>'method', '') IN ('opengraph', 'json_ld')) AND COALESCE(length(a."rawContent"), 0) < 240)) AS "contentEligible",
       EXISTS (SELECT 1 FROM article_analyses WHERE "articleId" = $1) AS "analysisExists",
       EXISTS (SELECT 1 FROM article_analyses WHERE "articleId" = $1 AND "fullAnalysisAt" IS NOT NULL) AS "analysisComplete",
       EXISTS (SELECT 1 FROM article_analyses WHERE "articleId" = $1 AND "invalidatedAt" IS NULL) AS "analysisNotInvalidated",
       EXISTS (SELECT 1 FROM article_analyses WHERE "articleId" = $1 AND "preScreenIsRelevant" = true) AS "analysisRelevant",
       (SELECT "publishedAt" FROM articles WHERE id = $1) AS "storedPublishedAt",
       now() AS "databaseNow", clock_timestamp() AS "clockNow", txid_current() AS "transactionId"`,
    [articleId, sourceId],
  );
  const result = await client.query(
    `SELECT a.id, a."sourceId", a.status, a."publishedAt", a."contentExtractionConfig",
            length(a."rawContent")::int AS "rawContentLength", a."deletedAt" AS "articleDeletedAt",
            s.type AS "sourceType", s."deletedAt" AS "sourceDeletedAt",
            aa.id AS "analysisId", aa."fullAnalysisAt", aa."invalidatedAt", aa."preScreenIsRelevant",
            count(*) OVER ()::int AS "candidateCount"
       FROM articles a
       JOIN article_analyses aa ON aa."articleId" = a.id
       JOIN sources s ON s.id = a."sourceId"
      WHERE a.id = $1 AND a."sourceId" = $2
        AND a."publishedAt" >= now() - interval '24 hours' AND a."publishedAt" < now()
        AND a."deletedAt" IS NULL AND s."deletedAt" IS NULL
        AND s.type IN ('rss', 'atom', 'web')
        AND NOT ((COALESCE(a."contentExtractionConfig"->>'method', '') IN ('opengraph', 'json_ld'))
          AND COALESCE(length(a."rawContent"), 0) < 240)
        AND aa."fullAnalysisAt" IS NOT NULL AND aa."invalidatedAt" IS NULL
        AND aa."preScreenIsRelevant" = true
        AND a.status = 'analyzed'`,
    [articleId, sourceId],
  );
  return {
    articleId,
    publishedAt,
    databaseNow: (await getDatabaseFingerprint()).databaseNow,
    predicates: predicateResult.rows[0],
    row: result.rows[0] ?? null,
  };
}

async function enqueue(name, data, jobId) {
  await queue.add(name, data, { jobId, removeOnComplete: false, removeOnFail: false });
}

async function seedArticle(index, publishedAt, articleSourceId = sourceId, isCandidate = true) {
  const articleId = randomUUID();
  articleIds.push(articleId);
  if (isCandidate) candidateArticleIds.push(articleId);
  await client.query(
    `INSERT INTO articles (id, "sourceId", title, url, "urlHash", "titleHash", author, "publishedAt", "summaryFromFeed", "rawContent", status, "contentExtractionMethod", "contentExtractionConfig", "contentFetchedAt", "publicClickCount", "personalTrackedOpenCount", "deletedAt", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, NULL, $7::timestamptz, $8, $9, 'analyzed', 'rss', '{"method":"rss"}', $7::timestamptz AT TIME ZONE 'UTC', 0, 0, NULL, now(), now())`,
    [
      articleId,
      articleSourceId,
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
    `INSERT INTO article_analyses (id, "articleId", "preScreenIsRelevant", "preScreenReason", "preScreenAt", "fullAnalysisAt", "shortSummary", "longSummary", "whyItMatters", "practicalValue", tags, "relevanceScore", "qualityScore", "finalScore", "shouldIncludeInDailyDigest", "shouldIncludeInWeeklyDigest", "complexityLevel", "materialType", "urgencyScore", evergreen, "breakingChanges", "releaseData", "securityData", "invalidatedAt", "deletedAt", "createdAt", "updatedAt")
     VALUES ($1, $2, true, 'replay', $3::timestamptz AT TIME ZONE 'UTC', $3::timestamptz AT TIME ZONE 'UTC', $4, $4, $4, $4, 'backend', 90, 90, 90, true, true, NULL, NULL, 50, false, false, NULL, NULL, NULL, NULL, now(), now())`,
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

async function getDigestShape(digestId) {
  const result = await client.query(
    `SELECT d.id, d.status, count(di.id)::int AS "itemCount",
            count(*) FILTER (WHERE di."isCandidate" = true)::int AS "candidateItems",
            count(DISTINCT a."sourceId")::int AS "sourceCount",
            array_agg(DISTINCT a."sourceId") FILTER (WHERE a.id IS NOT NULL) AS "sourceIds"
       FROM digests d
       LEFT JOIN digest_items di ON di."digestId" = d.id
       LEFT JOIN articles a ON a.id = di."articleId"
      WHERE d.id = $1
      GROUP BY d.id, d.status`,
    [digestId],
  );
  return result.rows[0] ?? null;
}

async function waitForDigestStatus(digestId) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const shape = await getDigestShape(digestId);
    if (shape && ['sent', 'failed', 'skipped_empty'].includes(shape.status)) return shape;
    await sleep(500);
  }
  throw new Error(`Timed out waiting for digest ${digestId} to be delivered`);
}

async function cleanup() {
  await client.query('BEGIN');
  try {
    // Delete the user first so digest items/facts and their article links cascade before the
    // source deletes its articles. This keeps the harness safe to rerun on the shared local DB.
    await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    await client.query(`DELETE FROM source_candidates WHERE id = $1`, [candidateId]);
    await client.query(`DELETE FROM sources WHERE id IN ($1, $2)`, [sourceId, activeSourceId]);
    await client.query(`DELETE FROM technology_interests WHERE id IN ($1, $2)`, [technologyId, interestId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  const preflightEvidence = await preflight();
  await client.connect();
  clientConnected = true;
  const databaseFingerprint = await getDatabaseFingerprint();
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
    `INSERT INTO sources (id, name, url, type, category, enabled, status, maturity, "consecutiveFailures", "trustScore", "lastCheckedAt", "lastSuccessfulFetchAt", "lastAttemptAt", "lastError", "processedArticleCount", "canonicalUrl", "feedUrl", "repositoryOwner", "repositoryName", "globalUsefulCount", "globalNotUsefulCount", "globalSavedCount", "globalOpenedCount", "globalInteractionScore", "deletedAt", "createdAt", "updatedAt") VALUES ($1, $2, $3, 'rss', 'node_typescript_nestjs', true, 'active', 'active', 0, 80, NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, 0, 0, 0, 0, 0, NULL, now(), now())`,
    [activeSourceId, `Active Replay Source ${suffix}`, `https://active-replay.example.invalid/${suffix}/feed.xml`],
  );
  await client.query(
    `INSERT INTO source_candidates (id, "normalizedUrl", domain, "seedKey", origin, "submittedByUserId", "technologyInterestId", "proposedName", "expectedSourceType", "relevanceReason", status, "detectedType", "proposedConfig", "validationError", "rejectionCode", "activatedSourceId", "lastValidatedAt", "createdAt", "updatedAt") VALUES ($1, $2, 'candidate-replay.example.invalid', NULL, 'seed', $3, $4, $5, 'rss', 'scheduled promotion replay', 'verified', 'rss', NULL, NULL, NULL, $6, now(), now(), now())`,
    [candidateId, `https://candidate-replay.example.invalid/${suffix}/feed.xml`, userId, technologyId, `Candidate Replay Source ${suffix}`, sourceId],
  );
  await client.query('COMMIT');

  const checks = [];
  for (let index = 1; index <= 3; index++) {
    // Leave a clear gap after the previous successful send. The builder uses the previous
    // sentAt as an exclusive lower bound and the current time as an upper bound.
    if (index > 1) await sleep(2500);
    const publishedAt = await getReplayPublishedAt();
    const articleId = await seedArticle(index, publishedAt);
    const fixtureEvidence = await inspectCandidateFixture(articleId, publishedAt);
    if (fixtureEvidence.row?.candidateCount !== 1) {
      throw new Error(
        `Replay fixture is absent from candidate SQL before enqueue: ${JSON.stringify({ databaseFingerprint, fixtureEvidence })}`,
      );
    }
    if (index === 1) await seedArticle('active', publishedAt, activeSourceId, false);
    const periodDate = new Date(Date.now() + index * 86_400_000).toISOString().slice(0, 10);
    const periodKey = `daily:${periodDate}`;
    const jobId = `replay-${userId}-${index}`;
    await enqueue('send-personal-digest', { userId, type: 'daily', periodKey }, jobId);
    const digest = await waitForDigest(periodKey, jobId);
    if (digest.status !== 'sent') {
      throw new Error(
        `${periodKey} ended ${digest.status}; job=${JSON.stringify(await getJobEvidence(jobId))} eligibility=${JSON.stringify(await getReplayEvidence(periodKey))}`,
      );
    }
    digestIds.push(digest.id);
    const counts = await countFactsAndEvidence();
    checks.push({ step: index, periodKey, digestId: digest.id, articleId: articleIds[index - 1], fixture: fixtureEvidence, job: await getJobEvidence(jobId), ...counts });
  }

  await enqueue('resend-digest', { digestId: digestIds[0] }, `replay-resend-${digestIds[0]}`);
  await sleep(3000);
  const afterResend = await countFactsAndEvidence();

  await enqueue('send-personal-digest', { userId, type: 'daily', periodKey: checks[0].periodKey }, `replay-duplicate-${suffix}`);
  await sleep(3000);
  const afterDuplicate = await countFactsAndEvidence();

  const weeklyKey = `weekly:${new Date().toISOString().slice(0, 10)}`;
  await enqueue('send-personal-digest', { userId, type: 'weekly', periodKey: weeklyKey }, `replay-weekly-${suffix}`);
  const weeklyJobId = `replay-weekly-${suffix}`;
  const weekly = await waitForDigest(weeklyKey, weeklyJobId);
  const afterWeekly = await countFactsAndEvidence();
  const dailyShapes = [];
  for (const digestId of digestIds) dailyShapes.push(await getDigestShape(digestId));
  const weeklyShape = await getDigestShape(weekly.id);

  // Give the administrator preview a fresh publication. It must exercise preview delivery,
  // while remaining outside the three scheduled candidate publications used for promotion.
  const previewArticleId = await seedArticle(4, await getReplayPublishedAt(), sourceId, false);

  const response = await fetch(`${backendUrl}/admin/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }),
  });
  if (!response.ok) throw new Error(`Admin login failed: ${response.status}`);
  const adminToken = (await response.json()).accessToken;
  const previewResponse = await fetch(`${backendUrl}/admin/digests/trigger`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ userId, type: 'daily' }),
  });
  if (!previewResponse.ok) throw new Error(`Preview trigger failed: ${previewResponse.status}`);
  const preview = await previewResponse.json();
  await sleep(5000);
  const afterPreview = await countFactsAndEvidence();
  const mailResponse = await fetch(`${mailUrl}/api/messages?to=${encodeURIComponent(email)}`);
  if (!mailResponse.ok) throw new Error(`Mock mail query failed: ${mailResponse.status}`);
  const mails = (await mailResponse.json()).data;
  const previewShape = await waitForDigestStatus(preview.digestId);
  const promotionState = await client.query(
    `SELECT s.maturity, c.status FROM sources s JOIN source_candidates c ON c."activatedSourceId" = s.id WHERE s.id = $1`,
    [sourceId],
  );

  const assertionFailures = [];
  if (checks.map((item) => item.evidence).join(',') !== '1,2,3') assertionFailures.push('daily evidence');
  if (afterResend.evidence !== 3) assertionFailures.push('resend evidence');
  if (afterDuplicate.evidence !== 3) assertionFailures.push('duplicate evidence');
  if (afterWeekly.evidence !== 3) assertionFailures.push('weekly evidence');
  if (afterPreview.evidence !== 3) assertionFailures.push('preview evidence');
  if (new Set(candidateArticleIds).size !== 3) assertionFailures.push('distinct candidate articles');
  if (new Set(digestIds).size !== 3) assertionFailures.push('distinct daily digests');
  if (dailyShapes.some((shape) => shape?.status !== 'sent' || shape.candidateItems !== 1)) {
    assertionFailures.push('daily digest shapes');
  }
  if (!dailyShapes.some((shape) =>
    shape?.itemCount >= 2 && shape.sourceCount >= 2 &&
    [sourceId, activeSourceId].every((id) => shape.sourceIds?.includes(id)))) {
    assertionFailures.push('multi-source daily digest');
  }
  if (weekly.status !== 'sent' || weeklyShape?.status !== 'sent') assertionFailures.push('weekly status');
  if (previewShape?.status !== 'sent') assertionFailures.push('preview status');
  if (promotionState.rows[0]?.maturity !== 'active' || promotionState.rows[0]?.status !== 'active') {
    assertionFailures.push('promotion state');
  }
  if (mails.length !== 6) assertionFailures.push(`mail count=${mails.length}`);
  if (mails.some((mail) => (Array.isArray(mail.to) ? mail.to : [mail.to]).some((recipient) => recipient !== email))) {
    assertionFailures.push('mail recipient');
  }
  if (assertionFailures.length > 0) {
    throw new Error(`Promotion replay assertions failed: ${assertionFailures.join(', ')}`);
  }

  console.log(JSON.stringify({
    userId, email, sourceId, activeSourceId, candidateId, articleIds, candidateArticleIds, previewArticleId, digestIds, preflightEvidence, databaseFingerprint,
    checks, resend: afterResend, duplicate: afterDuplicate,
    dailyShapes,
    weekly: { digestId: weekly.id, status: weekly.status, shape: weeklyShape, ...afterWeekly },
    preview: { digestId: preview.digestId, shape: previewShape, ...afterPreview },
    promotionState: promotionState.rows[0],
    mails: mails.map((mail) => ({ id: mail.id, subject: mail.subject, to: mail.to })),
    expected: 'scheduled Daily evidence 1,2,3; resend/duplicate/Weekly/preview promotion evidence unchanged at 3',
  }, null, 2));
}

async function run() {
  let primaryError;
  let cleanupError;
  try {
    await main();
  } catch (error) {
    primaryError = error;
  }

  try {
    if (clientConnected) await cleanup();
  } catch (error) {
    cleanupError = error;
  }

  await queue.close();
  await client.end().catch(() => undefined);

  if (primaryError && cleanupError) {
    throw new AggregateError([primaryError, cleanupError], 'Replay and cleanup both failed');
  }
  if (primaryError) throw primaryError;
  if (cleanupError) throw cleanupError;
}

await run();
