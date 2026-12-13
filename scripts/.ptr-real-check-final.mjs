import { chromium } from 'playwright';
import fs from 'node:fs';
const email = fs.readFileSync('/tmp/ptr-real-check-email', 'utf8').trim();
const password = fs.readFileSync('/tmp/ptr-real-check-password', 'utf8').trim();
const expectedArticle = fs.readFileSync('/tmp/ptr-real-check-article', 'utf8').trim();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
page.setDefaultTimeout(20000);
const requests = [];
page.on('request', (request) => {
  if (request.url().includes('/saved-articles/')) requests.push(`${request.method()} ${request.url()}`);
});
try {
  await page.goto('http://localhost:4300/login', { waitUntil: 'networkidle' });
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: /sign in|log in/i }).click();
  await page.waitForURL('**/radar**');
  const radar = page.locator('main.radar');
  await radar.waitFor();
  await page.waitForFunction(() => document.querySelectorAll('a.content').length > 0);
  const topNav = page.locator('app-date-navigation').first();
  const filterBox = page.locator('.filters');
  const navBoxBefore = await topNav.boundingBox();
  const filterBoxValue = await filterBox.boundingBox();
  const navMargin = await topNav.evaluate((el) => getComputedStyle(el).marginBlockStart);
  await radar.getByRole('button', { name: /Saved only/ }).click();
  await page.waitForFunction(() => new URL(location.href).searchParams.get('saved') === '1');
  await page.waitForFunction(() => document.querySelectorAll('a.content').length > 0);
  const savedRows = radar.locator('a.content').locator('..');
  const before = await savedRows.count();
  const savedTitles = await savedRows.locator('h4').allTextContents();
  const savedArticleIds = await savedRows.locator('a.content').evaluateAll((links) => links.map((a) => a.getAttribute('href')?.split('/').pop()));
  if (!savedArticleIds.includes(expectedArticle)) throw new Error(`Fixture article absent from saved-only feed (${expectedArticle})`);
  const savedButton = savedRows.filter({ has: page.locator(`a[href="/signals/${expectedArticle}"]`) }).locator('.actions button').last();
  if ((await savedButton.count()) !== 1) throw new Error('Saved fixture card action not found');
  const deleteResponsePromise = page.waitForResponse((response) => response.request().method() === 'DELETE' && response.url().includes('/saved-articles/'));
  await savedButton.click();
  const deleteResponse = await deleteResponsePromise;
  if (deleteResponse.status() !== 204) throw new Error(`DELETE returned ${deleteResponse.status()}`);
  await page.waitForFunction((count) => document.querySelectorAll('a.content').length === count - 1, before);
  const afterClick = await savedRows.count();
  if (afterClick !== before - 1) throw new Error(`Card remained after unsave (${afterClick}/${before})`);
  await page.reload({ waitUntil: 'networkidle' });
  await radar.waitFor();
  await page.waitForTimeout(500);
  const afterReload = await radar.locator('a.content').count();
  const reloadIds = await radar.locator('.signal-row a.content').evaluateAll((links) => links.map((a) => a.getAttribute('href')?.split('/').pop()));
  if (reloadIds.includes(expectedArticle)) throw new Error('Unsaved fixture article returned after reload');
  const navBoxAfter = await page.locator('app-date-navigation').first().boundingBox();
  console.log(JSON.stringify({
    authenticated: true,
    savedOnlyBefore: before,
    afterDelete: afterClick,
    afterReload,
    deletedArticle: expectedArticle,
    deleteStatus: deleteResponse.status(),
    deleteObserved: requests,
    dateNavMarginBlockStart: navMargin,
    dateNavTop: navBoxBefore?.y,
    filtersBottom: filterBoxValue ? filterBoxValue.y + filterBoxValue.height : null,
    dateNavGapFromFilters: navBoxBefore && filterBoxValue ? navBoxBefore.y - (filterBoxValue.y + filterBoxValue.height) : null,
    dateNavTopAfterReload: navBoxAfter?.y,
    savedTitles,
  }, null, 2));
} finally { await browser.close(); }
