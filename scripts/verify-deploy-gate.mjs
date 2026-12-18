#!/usr/bin/env node

function validateGate({
  prNumber,
  prAssociationCount,
  prBase,
  prMergedAt,
  prMergeCommitSha,
  mergeSha,
  prHeadSha,
  latestRunSha,
  latestRunStatus,
  latestRunConclusion,
  requiredJobs,
}) {
  const failures = [];

  if (prAssociationCount !== 1) failures.push(`expected exactly one merged PR association, found ${prAssociationCount ?? 'missing'}`);
  if (!prNumber) failures.push('the merge commit is not associated with a pull request');
  if (prBase !== 'main') failures.push(`the pull request targets ${prBase || 'an unknown branch'}, not main`);
  if (!prMergedAt) failures.push('the pull request is not merged');
  if (!mergeSha || prMergeCommitSha !== mergeSha) failures.push('the pull request merge commit does not match the deployed commit');
  if (!prHeadSha) failures.push('the pull request head SHA is missing');
  if (latestRunSha !== prHeadSha) failures.push('the latest PR check run is not for the exact PR head SHA');
  if (latestRunStatus !== 'completed') failures.push(`the latest PR check run status is ${latestRunStatus || 'missing'}, not completed`);
  if (latestRunConclusion !== 'success') failures.push(`the latest PR check run conclusion is ${latestRunConclusion || 'missing'}, not success`);

  for (const requiredName of ['Run Tests', 'Build Application', 'Test and build']) {
    const matches = requiredJobs.filter((job) => job.name === requiredName);
    if (matches.length !== 1) {
      failures.push(`required job ${requiredName} appeared ${matches.length} times`);
      continue;
    }
    const [job] = matches;
    if (job.status !== 'completed' || job.conclusion !== 'success') {
      failures.push(`required job ${requiredName} is ${job.status || 'missing'}/${job.conclusion || 'missing'}`);
    }
  }

  return failures;
}

function readEnvironment() {
  let requiredJobs = [];
  try {
    requiredJobs = JSON.parse(process.env.REQUIRED_JOBS_JSON || '[]');
  } catch {
    requiredJobs = [];
  }
  return {
    prNumber: process.env.PR_NUMBER,
    prAssociationCount: Number(process.env.PR_ASSOCIATION_COUNT),
    prBase: process.env.PR_BASE,
    prMergedAt: process.env.PR_MERGED_AT,
    prMergeCommitSha: process.env.PR_MERGE_COMMIT_SHA,
    mergeSha: process.env.MERGE_SHA,
    prHeadSha: process.env.PR_HEAD_SHA,
    latestRunSha: process.env.LATEST_RUN_SHA,
    latestRunStatus: process.env.LATEST_RUN_STATUS,
    latestRunConclusion: process.env.LATEST_RUN_CONCLUSION,
    requiredJobs,
  };
}

function runSelfTest() {
  const base = {
    prNumber: '42',
    prAssociationCount: 1,
    prBase: 'main',
    prMergedAt: '2026-12-18T10:00:00Z',
    prMergeCommitSha: 'merge789',
    mergeSha: 'merge789',
    prHeadSha: 'abc123',
    latestRunSha: 'abc123',
    latestRunStatus: 'completed',
    latestRunConclusion: 'success',
    requiredJobs: [
      { name: 'Run Tests', status: 'completed', conclusion: 'success' },
      { name: 'Build Application', status: 'completed', conclusion: 'success' },
      { name: 'Test and build', status: 'completed', conclusion: 'success' },
    ],
  };
  const cases = [
    ['accepts an exact successful merged head', base, false],
    ['rejects an unmerged pull request', { ...base, prMergedAt: '' }, true],
    ['rejects an ambiguous PR association', { ...base, prAssociationCount: 2 }, true],
    ['rejects a newer in-progress run', { ...base, latestRunStatus: 'in_progress', latestRunConclusion: '' }, true],
    ['rejects a stale successful run', { ...base, latestRunSha: 'old456' }, true],
    ['rejects a failed latest run', { ...base, latestRunConclusion: 'failure' }, true],
    ['rejects a missing required job', { ...base, requiredJobs: base.requiredJobs.slice(1) }, true],
    ['rejects a skipped required job', { ...base, requiredJobs: base.requiredJobs.map((job) => job.name === 'Build Application' ? { ...job, status: 'completed', conclusion: 'skipped' } : job) }, true],
  ];

  for (const [name, input, shouldFail] of cases) {
    const failed = validateGate(input).length > 0;
    if (failed !== shouldFail) throw new Error(`self-test failed: ${name}`);
  }
  console.log(`Deployment gate self-test passed (${cases.length} cases).`);
}

if (process.argv.includes('--self-test')) {
  runSelfTest();
} else {
  const failures = validateGate(readEnvironment());
  if (failures.length > 0) {
    console.error('Deployment gate failed:');
    for (const failure of failures) console.error(`- ${failure}`);
    process.exitCode = 1;
  } else {
    console.log('Deployment gate passed: merged PR, exact head, and latest successful checks verified.');
  }
}

export { validateGate };
