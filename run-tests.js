#!/usr/bin/env node
/**
 * Lightweight end-to-end regression suite. Loads the built dist file in a
 * real (headless) browser via Playwright, drives it through each input
 * path, and checks the resulting .ics against a real iCalendar parser
 * (node-ical) so we're testing what a real calendar app would actually see.
 *
 * Run `npm run build` first. Then `npm test`.
 */
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const { chromium } = require('playwright');
const ical = require('node-ical');

const DIST_FILE = path.join(__dirname, '..', 'dist', 'calendar-event-extractor.html');
const FIXTURES = path.join(__dirname, 'fixtures');

let failures = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log('  ok -', name);
  } catch (err) {
    failures++;
    console.error('  FAIL -', name);
    console.error('   ', err.message);
  }
}

async function newPage(browser) {
  const page = await browser.newPage();
  page.on('pageerror', (err) => console.error('  [pageerror]', err.message));
  await page.goto('file://' + DIST_FILE);
  await page.waitForFunction(() => window.pdfjsLib && window.XLSX, { timeout: 15000 });
  return page;
}

function parseIcs(text) {
  const data = ical.sync.parseICS(text);
  return Object.values(data).filter((e) => e.type === 'VEVENT');
}

async function main() {
  if (!fs.existsSync(DIST_FILE)) {
    console.error('dist/calendar-event-extractor.html not found — run `npm run build` first.');
    process.exit(1);
  }

  // PLAYWRIGHT_CHROMIUM_PATH lets CI/sandboxed environments point at an
  // already-installed browser binary instead of Playwright's own download.
  const launchOpts = { headless: true };
  if (process.env.PLAYWRIGHT_CHROMIUM_PATH) launchOpts.executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
  const browser = await chromium.launch(launchOpts);

  console.log('PDF schedule (structured table + Home/Away team detection)');
  await test('extracts all 7 games from the sample PDF with correct dates/times', async () => {
    const page = await newPage(browser);
    await (await page.$('#fileInput')).setInputFiles(path.join(FIXTURES, 'sample-schedule.pdf'));
    await page.waitForSelector('#mappingCard:not(.hidden)', { timeout: 15000 });
    await page.fill('#myTeamInput', 'Gartner');
    await page.click('#buildPreviewBtn');
    await page.waitForSelector('#previewCard:not(.hidden)');
    await page.click('#generateIcsBtn');
    await page.waitForSelector('#downloadWrap:not(.hidden)');
    const icsText = await page.evaluate(() => window._lastIcsText);
    const events = parseIcs(icsText);
    assert.strictEqual(events.length, 7, 'expected 7 events');
    const week1 = events.find((e) => e.start.toISOString().startsWith('2026-09-12'));
    assert.ok(week1, 'week 1 (9/12/2026) event present');
    assert.strictEqual(week1.start.getUTCHours(), 9, 'week 1 start hour');
    assert.match(week1.summary, /Tall Grass Park/);
    await page.close();
  });

  console.log('CSV schedule (explicit header row)');
  await test('reads header-labelled columns and honors an explicit end time', async () => {
    const page = await newPage(browser);
    await (await page.$('#fileInput')).setInputFiles(path.join(FIXTURES, 'sample-schedule.csv'));
    await page.waitForSelector('#mappingCard:not(.hidden)');
    await page.click('#buildPreviewBtn');
    await page.waitForSelector('#previewCard:not(.hidden)');
    await page.click('#generateIcsBtn');
    await page.waitForSelector('#downloadWrap:not(.hidden)');
    const icsText = await page.evaluate(() => window._lastIcsText);
    const events = parseIcs(icsText);
    assert.strictEqual(events.length, 2);
    const practice = events.find((e) => /Team Practice/.test(e.summary));
    assert.ok(practice);
    // 6:00 PM -> 7:30 PM explicit end time (not the 60-minute default)
    const mins = (practice.end - practice.start) / 60000;
    assert.strictEqual(mins, 90, 'explicit end time should be honored');
    await page.close();
  });

  console.log('Pasted free text (unstructured fallback)');
  await test('extracts dates/times from plain lines and handles all-day events', async () => {
    const page = await newPage(browser);
    await page.click('.tab-btn[data-tab="paste"]');
    const text = [
      '9/12/2026 6:00 PM Team Practice - City Park Field 2',
      '9/1/2026 Labor Day - No Practice',
    ].join('\n');
    await page.fill('#pasteArea', text);
    await page.click('#parsePasteBtn');
    await page.waitForSelector('#mappingCard:not(.hidden)');
    await page.click('#buildPreviewBtn');
    await page.waitForSelector('#previewCard:not(.hidden)');
    await page.click('#generateIcsBtn');
    await page.waitForSelector('#downloadWrap:not(.hidden)');
    const icsText = await page.evaluate(() => window._lastIcsText);
    const events = parseIcs(icsText);
    assert.strictEqual(events.length, 2);
    const allDay = events.find((e) => e.datetype === 'date');
    assert.ok(allDay, 'Labor Day should be detected as an all-day event');
    await page.close();
  });

  await browser.close();

  console.log('');
  if (failures) {
    console.error(failures + ' test(s) failed.');
    process.exit(1);
  } else {
    console.log('All tests passed.');
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
