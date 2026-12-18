#!/usr/bin/env node

function validateGate({
  prNumber,
  prBase,
  prMergedAt,
  prHeadSha,
  latestCheckSha,
  latestCheckConclusion,
}) {
  const failures = [];

  if (!prNumber) failures.push('the merge commit is not associated with a pull request');
  if (prBase !== 'main') failures.push(`the pull request targets ${prBase || 'an unknown branch'}, not main`);
  if (!prMergedAt) failures.push('the pull request is not merged');
  if (!prHeadSha) failures.push('the pull request head SHA is missing');
  if (latestCheckSha !== prHeadSha) failures.push('the latest completed PR check is not for the exact merged head SHA');
  if (latestCheckConclusion !== 'success') failures.push(`the latest PR check conclusion is ${latestCheckConclusion || 'missing'}, not success`);

  return failures;
}

function readEnvironment() {
  return {
    prNumber: process.env.PR_NUMBER,
    prBase: process.env.PR_BASE,
    prMergedAt: process.env.PR_MERGED_AT,
    prHeadSha: process.env.PR_HEAD_SHA,
    latestCheckSha: process.env.LATEST_CHECK_SHA,
    latestCheckConclusion: process.env.LATEST_CHECK_CONCLUSION,
  };
}

function runSelfTest() {
  const base = {
    prNumber: '42',
    prBase: 'main',
    prMergedAt: '2026-12-18T10:00:00Z',
    prHeadSha: 'abc123',
    latestCheckSha: 'abc123',
    latestCheckConclusion: 'success',
  };
  const cases = [
    ['accepts an exact successful merged head', base, false],
    ['rejects an unmerged pull request', { ...base, prMergedAt: '' }, true],
    ['rejects a stale successful check', { ...base, latestCheckSha: 'old456' }, true],
    ['rejects a failed latest check', { ...base, latestCheckConclusion: 'failure' }, true],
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
