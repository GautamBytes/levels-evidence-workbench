import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const screenshotsDir = path.join(projectRoot, 'docs', 'screenshots');
fs.mkdirSync(screenshotsDir, { recursive: true });

const DEFAULT_MAC_CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const APP_PORT = 4195;
const CDP_PORT = 9228;
const APP_URL = `http://127.0.0.1:${APP_PORT}`;

function validateExecutable(filePath) {
  if (!fs.existsSync(filePath)) {
    return { ok: false, reason: 'path does not exist' };
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    return { ok: false, reason: 'path is not a regular file' };
  }
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
  } catch {
    return { ok: false, reason: 'file is not executable' };
  }
  return { ok: true };
}

function resolveChromeExecutable() {
  const override = process.env.CHROME_BIN?.trim();
  if (override) {
    const check = validateExecutable(override);
    if (!check.ok) {
      throw new Error(
        `Invalid CHROME_BIN executable "${override}" (${check.reason}).\n` +
          `Point CHROME_BIN to a valid Chrome or Chromium binary, for example:\n` +
          `  CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node scripts/verify-chromium.mjs\n` +
          `  CHROME_BIN="/usr/bin/chromium" node scripts/verify-chromium.mjs`
      );
    }
    return { executablePath: override, source: 'CHROME_BIN' };
  }

  const fallbackCheck = validateExecutable(DEFAULT_MAC_CHROME_BIN);
  if (fallbackCheck.ok) {
    return { executablePath: DEFAULT_MAC_CHROME_BIN, source: 'macOS default fallback' };
  }

  throw new Error(
    `No usable Chrome or Chromium binary found.\n` +
      `- Checked default macOS fallback: ${DEFAULT_MAC_CHROME_BIN} (${fallbackCheck.reason})\n` +
      `- Set CHROME_BIN to your Chrome/Chromium executable and rerun:\n` +
      `    CHROME_BIN="/path/to/chrome-or-chromium" node scripts/verify-chromium.mjs\n` +
      `- Or install Playwright Chromium once and pass its binary path via CHROME_BIN.`
  );
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.consoleErrors = [];
    this.pageErrors = [];
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.pageErrors.push(msg.params?.exceptionDetails?.text ?? 'Uncaught exception');
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const txt = (msg.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ');
        this.consoleErrors.push(txt);
      }
    });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('DOM.enable');
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`JS Eval Error: ${res.exceptionDetails.text}`);
    }
    return res.result?.value;
  }

  async setViewport(width, height) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 2,
      mobile: width <= 480,
    });
    await sleep(250);
  }

  async clickButtonByText(substring) {
    const ok = await this.eval(`(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      const target = btns.find((b) => !b.disabled && b.textContent && b.textContent.includes(${JSON.stringify(substring)}));
      if (!target) return false;
      target.click();
      return true;
    })()`);
    if (!ok) {
      throw new Error(`Could not find enabled button containing: ${substring}`);
    }
    await sleep(450);
  }

  async waitForText(substring, timeoutMs = 8000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = await this.eval(
        `document.body && document.body.innerText.includes(${JSON.stringify(substring)})`
      );
      if (found) return;
      await sleep(150);
    }
    throw new Error(`Timed out waiting for text on page: ${substring}`);
  }

  async screenshotFullPage(filePath) {
    const metrics = await this.send('Page.getLayoutMetrics');
    const contentHeight = Math.min(2800, Math.ceil(metrics.cssContentSize?.height ?? 1100));
    const width = Math.ceil(metrics.cssLayoutViewport?.clientWidth ?? 1440);
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height: contentHeight,
      deviceScaleFactor: 2,
      mobile: width <= 480,
    });
    await sleep(200);
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
  }

  close() {
    if (this.ws) this.ws.close();
  }
}

async function openNewTab(url) {
  const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?${encodeURIComponent(url)}`, {
    method: 'PUT',
  });
  const target = await res.json();
  const cdp = new CdpSession(target.webSocketDebuggerUrl);
  await cdp.connect();
  await sleep(700);
  return { cdp, targetId: target.id };
}

async function runLayoutAudit(cdp, screenName) {
  const viewports = [
    { name: '1440px', width: 1440, height: 900 },
    { name: '768px', width: 768, height: 1024 },
    { name: '390px', width: 390, height: 844 },
  ];
  const results = [];
  for (const vp of viewports) {
    await cdp.setViewport(vp.width, vp.height);
    const check = await cdp.eval(`(() => {
      const scrollW = document.documentElement.scrollWidth;
      const innerW = window.innerWidth;
      const overflowPx = Math.max(0, scrollW - innerW);

      const svgs = Array.from(document.querySelectorAll('svg.svg-chart'));
      let clippedSvgTexts = 0;
      for (const svg of svgs) {
        const sRect = svg.getBoundingClientRect();
        const texts = Array.from(svg.querySelectorAll('text'));
        for (const t of texts) {
          const r = t.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          if (r.left < sRect.left - 4 || r.right > sRect.right + 4) {
            clippedSvgTexts += 1;
          }
        }
      }

      const clippedHeaders = Array.from(document.querySelectorAll('h1, h2')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.right > innerW + 2;
      }).length;

      return { scrollW, innerW, overflowPx, clippedSvgTexts, clippedHeaders };
    })()`);

    if (check.overflowPx > 0 || check.clippedSvgTexts > 0 || check.clippedHeaders > 0) {
      throw new Error(
        `Layout audit FAILED on ${screenName} at ${vp.name}: ${JSON.stringify(check)}`
      );
    }
    results.push({ screen: screenName, viewport: vp.name, ...check });
  }
  await cdp.setViewport(1440, 900);
  return results;
}

async function main() {
  const chrome = resolveChromeExecutable();
  console.log(`Using Chromium executable (${chrome.source}): ${chrome.executablePath}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'levels-chromium-e2e-'));
  const dbPath = path.join(tmpDir, 'chromium-verify.sqlite');
  const chromeUserDir = path.join(tmpDir, 'chrome-profile');
  fs.mkdirSync(chromeUserDir, { recursive: true });

  const serverProc = spawn(
    process.execPath,
    [path.join(projectRoot, 'dist', 'server', 'server', 'index.js')],
    {
      cwd: projectRoot,
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(APP_PORT),
        LEVELS_WORKBENCH_DB: dbPath,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  const chromeProc = spawn(
    chrome.executablePath,
    [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${chromeUserDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  const auditReport = [];

  try {
    await waitForHttp(`${APP_URL}/healthz`);
    await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/version`);

    const { cdp: tab1 } = await openNewTab(APP_URL);
    await tab1.setViewport(1440, 900);

    // =========================================================================
    // WORKFLOW 1: PERSONAL EXPERIMENT REVIEW (Mid-gap, +25m Start-gap, Backfill & Recovery)
    // =========================================================================
    await tab1.waitForText('2 of 3 valid pairs');
    await tab1.waitForText('Inconclusive');
    await tab1.waitForText('40-minute gap');
    await tab1.waitForText('-31 mg/dL');
    if (!(await tab1.eval(`document.querySelector('.exp-plot svg').textContent.includes('40 min gap')`))) {
      throw new Error('Missing 40-minute gap on the chart');
    }
    await tab1.screenshotFullPage(
      path.join(screenshotsDir, '1-experiment-review-sensor-gap.png')
    );

    // Verify REGRESSION FIX 1: +25m start-of-window boundary gap!
    await tab1.clickButtonByText('Simulate start gap');
    await tab1.waitForText('25-minute gap');
    await tab1.waitForText('Pair 4 · Excluded');
    if (!(await tab1.eval(`document.querySelector('.exp-plot svg').textContent.includes('25 min gap')`))) {
      throw new Error('Missing 25-minute start gap on the chart');
    }
    await tab1.waitForText('2 of 3 valid pairs');
    await tab1.screenshotFullPage(
      path.join(screenshotsDir, '1c-experiment-start-boundary-gap.png')
    );

    // Audit Screen 1 with the start-boundary gap chart at 1440 / 768 / 390px!
    auditReport.push(...(await runLayoutAudit(tab1, 'Screen 1: Experiment Start-Boundary Gap')));
    await tab1.setViewport(390, 844);
    await tab1.screenshotFullPage(
      path.join(screenshotsDir, 'mobile-390px-experiment.png')
    );
    await tab1.setViewport(1440, 900);

    // Delayed Apple Health backfill -> Pending backfill
    await tab1.clickButtonByText('Simulate delay');
    await tab1.waitForText('Waiting for Apple Health');
    await tab1.screenshotFullPage(
      path.join(screenshotsDir, '1b-experiment-pending-backfill.png')
    );

    // Deliver backfill -> Valid 3/3 result
    await tab1.clickButtonByText('Deliver readings');
    await tab1.waitForText('-16 mg/dL');
    await tab1.waitForText('3 included');

    // Keyboard ArrowRight navigation & focus transfer to Screen 2
    await tab1.eval(`(() => {
      const tabExp = document.getElementById('tab-experiment');
      tabExp.focus();
      tabExp.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    })()`);
    await sleep(300);
    const kbMovedToLabs = await tab1.eval(
      `document.getElementById('tab-labs')?.getAttribute('aria-selected') === 'true' && document.activeElement?.id === 'tab-labs'`
    );
    if (!kbMovedToLabs) {
      throw new Error('Keyboard ArrowRight tab navigation or focus transfer failed!');
    }

    // =========================================================================
    // WORKFLOW 2: LAB RESULT RECONCILIATION (Duplicates, Newer Amendment, Late Older Amendment & Undated Conflict)
    // =========================================================================
    await tab1.waitForText('Lab result history');
    await tab1.waitForText('3 draws');
    await tab1.clickButtonByText('Add portal copy');
    await tab1.waitForText('Two reports, one draw');
    await tab1.waitForText('Fasting unknown');
    await tab1.waitForText('5.22 mmol/L');
    await tab1.waitForText('3 draws');

    await tab1.clickButtonByText('Add amendment');
    await tab1.waitForText('Review required');
    await tab1.waitForText('106 mg/dL');
    await tab1.clickButtonByText('Test stale publish');
    await tab1.waitForText('Publish blocked');
    await tab1.waitForText('1 blocked attempt');
    await tab1.eval("document.querySelector('.lr-citations').open = true");
    await tab1.waitForText('HTTP 409 STALE_CLINICIAN_SUMMARY');

    await tab1.eval("document.querySelector('.lr-fixtures').open = true");
    await tab1.clickButtonByText('Ingest PDF 5: Late Older Amendment (Aug 17, 100 mg/dL)');
    await tab1.waitForText('Late-arriving older report preserved with full provenance');
    await tab1.eval("document.querySelector('.lr-history').open = true");
    await tab1.waitForText('100 mg/dL');
    const checkCurrent = async () => {
      const current = await tab1.eval("document.querySelector('.lr-compare .lr-line:nth-child(2) strong')?.innerText");
      if (current !== '106 mg/dL') throw new Error('Amendment chronology changed the active value to ' + current);
    };
    await checkCurrent();
    await tab1.clickButtonByText('Ingest PDF 6: Undated Conflicting Amendment (Needs Review)');
    await tab1.waitForText('Needs Review — Ambiguous Lab & Amendment Queue (1 pending)');
    await checkCurrent();
    await tab1.eval("document.querySelectorAll('.lr-fold').forEach(el => el.open = false)");
    await tab1.screenshotFullPage(
      path.join(screenshotsDir, '2-lab-reconciliation-stale-review.png')
    );
    auditReport.push(...(await runLayoutAudit(tab1, 'Screen 2: Lab Amendment Chronology & Review')));

    await tab1.clickButtonByText('Refresh citations');
    await tab1.waitForText('0 outdated citations');
    await tab1.clickButtonByText('Simulate publish');
    await tab1.waitForText('Published locally');
    await checkCurrent();

    // =========================================================================
    // WORKFLOW 3: AI LOG CHANGE REVIEW (2-Tab Stale Block, Note-Only Atomic Undo, & Conflicting Nutrition Undo)
    // =========================================================================
    await tab1.clickButtonByText('Reset demo');
    await sleep(500);
    await tab1.clickButtonByText('Log changes');
    await tab1.waitForText('Review a lunch merge');
    await tab1.waitForText('5,760 kcal');

    // Run independent local MCP stdio client
    await tab1.clickButtonByText('Propose via MCP');
    await tab1.waitForText('The local MCP client proposed a merge');
    await tab1.eval("document.querySelector('.log-review details').open = true");
    await tab1.waitForText('independent-local-mcp-client (stdio)');
    await tab1.eval("document.querySelector('.log-review details').open = false");

    // Second browser tab concurrent edit -> stale approval blocked 409
    const { cdp: tab2 } = await openNewTab(`${APP_URL}/?tab=ai`);
    await tab2.setViewport(1280, 900);
    await tab2.waitForText('Review a lunch merge');
    await tab2.eval("document.getElementById('meal-title-input').closest('details').open = true");
    await tab2.waitForText('Member Meal Editor (meal_aug21_a)');
    await tab2.eval(`(() => {
      const carbs = document.getElementById('meal-carbs-input');
      const notes = document.getElementById('meal-notes-input');
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal(carbs, '38');
      setVal(notes, 'Second-tab edit: added roasted pumpkin seeds');
    })()`);
    await sleep(200);
    await tab2.clickButtonByText('Save changes');
    await tab2.waitForText('Saved manual edit to meal_aug21_a (now v2)');
    tab2.close();

    // Back in Tab 1 -> Apply stale preview -> 409 STALE_RECORD_VERSION
    await tab1.clickButtonByText('Approve merge');
    await tab1.waitForText('HTTP 409 STALE_RECORD_VERSION');
    await tab1.waitForText('Outdated preview');
    await tab1.screenshotFullPage(
      path.join(screenshotsDir, '3-ai-log-change-review-stale-conflict.png')
    );

    // Refresh -> Apply once -> Verify Pair 3 (+28 mg/dL) & Weekly Calories (5,760 kcal) & Idempotent Retry
    await tab1.clickButtonByText('Refresh preview');
    await tab1.waitForText('Preview refreshed. Review the current values');
    await tab1.clickButtonByText('Approve merge');
    await tab1.waitForText('Merge applied once. Experiment Pair 3 and Weekly Summary recalculated');
    await tab1.waitForText('+28 mg/dL');
    await tab1.waitForText('10 meals · 5,760 kcal');

    await tab1.clickButtonByText('Retry apply');
    await tab1.waitForText('Idempotent retry confirmed');

    // Verify REGRESSION FIX 3A: Note-only edit after merge -> Atomic Undo preserves note AND keeps 5,760 kcal (NEVER 5,950)!
    await tab1.eval("document.getElementById('meal-title-input').closest('details').open = true");
    await tab1.eval(`(() => {
      const notes = document.getElementById('meal-notes-input');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(notes, 'Note-only edit: ate outdoors, felt great');
      notes.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(150);
    await tab1.clickButtonByText('Save changes');
    await tab1.waitForText('Saved manual edit to meal_aug21_a (now v4)');

    await tab1.eval("document.getElementById('meal-title-input').closest('details').open = false");
    await tab1.clickButtonByText('Undo merge');
    await tab1.waitForText('Restored both entries and kept the later edit.');
    await tab1.waitForText('11 meals · 5,760 kcal');
    await tab1.waitForText('+31 mg/dL');
    await tab1.waitForText('Note-only edit: ate outdoors, felt great');

    // Verify REGRESSION FIX 3B: Conflicting nutrition edit after merge -> Undo blocks (409), keeps split merged, shows member resolution controls!
    await tab1.clickButtonByText('Propose via MCP');
    await tab1.waitForText('Approve merge');
    await tab1.clickButtonByText('Approve merge');
    await tab1.waitForText('10 meals · 5,760 kcal');

    await tab1.eval("document.getElementById('meal-title-input').closest('details').open = true");
    await tab1.eval(`(() => {
      const cal = document.getElementById('meal-calories-input');
      const carbs = document.getElementById('meal-carbs-input');
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal(cal, '700');
      setVal(carbs, '62');
    })()`);
    await sleep(150);
    await tab1.clickButtonByText('Save changes');
    await tab1.waitForText('10 meals · 5,830 kcal');

    await tab1.eval("document.getElementById('meal-title-input').closest('details').open = false");
    await tab1.clickButtonByText('Undo merge');
    await tab1.waitForText('HTTP 409 UNDO_CONFLICT');
    await tab1.waitForText('The merged values changed. Choose which version to keep.');
    await tab1.waitForText('10 meals · 5,830 kcal'); // split log NOT reactivated!
    await tab1.screenshotFullPage(
      path.join(screenshotsDir, '3b-ai-log-change-review-undo-conflict.png')
    );

    // Audit Screen 3 Undo Conflict UI at 1440 / 768 / 390px!
    auditReport.push(...(await runLayoutAudit(tab1, 'Screen 3: AI Review Undo Conflict')));

    // =========================================================================
    // NEW REGRESSION 2 (TWO-CONTEXT STALE UNDO CONFLICT RESOLUTION)
    // Context 1 holds open 62g conflict -> Context 2 saves 75g carbs + new title!
    // =========================================================================
    const { cdp: tab3 } = await openNewTab(`${APP_URL}/?tab=ai`);
    await tab3.setViewport(1280, 900);
    await tab3.waitForText('Review a lunch merge');
    await tab3.eval("document.getElementById('meal-title-input').closest('details').open = true");
    await tab3.waitForText('Member Meal Editor (meal_aug21_a)');
    await tab3.eval(`(() => {
      const title = document.getElementById('meal-title-input');
      const carbs = document.getElementById('meal-carbs-input');
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal(title, 'Updated Lunch Bowl — Context 2');
      setVal(carbs, '75');
    })()`);
    await sleep(150);
    await tab3.clickButtonByText('Save changes');
    await tab3.waitForText('Saved manual edit to meal_aug21_a (now v8)');
    tab3.close();

    // Back in Context 1 (still displaying stale v7 / 62g conflict!): click Discard -> MUST reject 409 STALE_UNDO_CONFLICT!
    await tab1.clickButtonByText('Discard edit and restore both entries');
    await tab1.waitForText('HTTP 409 STALE_UNDO_CONFLICT');
    await tab1.waitForText('Now 75g');
    await tab1.waitForText('Updated Lunch Bowl — Context 2');
    await tab1.waitForText('10 meals · 5,830 kcal'); // zero mutation, split still merged!
    await tab1.screenshotFullPage(
      path.join(screenshotsDir, '3c-stale-undo-conflict-blocked.png')
    );

    // Now review the UPDATED conflict (75g, v8) and confirm Discard -> restores 11 meals · 5,760 kcal AND preserves new title!
    await tab1.clickButtonByText('Discard edit and restore both entries');
    await tab1.waitForText('Conflict resolved: atomically restored pre-merge nutrition');
    await tab1.waitForText('11 meals · 5,760 kcal');
    await tab1.waitForText('+31 mg/dL');
    await tab1.waitForText('Updated Lunch Bowl — Context 2');

    // =========================================================================
    // NEW REGRESSION 1 (SAME-MEAL PROTOCOL ENFORCEMENT IN BROWSER)
    // Deliver Pair 4 (3/3 valid) -> edit Pair 3 walk lunch to Synthetic pizza and soda (135g) -> Pair 3 Excluded (meal)!
    // =========================================================================
    await tab1.clickButtonByText('Reset demo');
    await sleep(500);
    await tab1.eval(`document.getElementById('tab-experiment').click()`);
    await tab1.clickButtonByText('Deliver readings');
    await tab1.waitForText('-16 mg/dL');
    await tab1.waitForText('3 included');

    await tab1.eval(`document.getElementById('tab-ai').click()`);
    await tab1.waitForText('Manual editor and activity');
    await tab1.eval(`document.getElementById('meal-title-input').closest('details').open = true`);
    await tab1.waitForText('Member Meal Editor (meal_aug21_a)');
    await tab1.eval(`(() => {
      const title = document.getElementById('meal-title-input');
      const carbs = document.getElementById('meal-carbs-input');
      const setVal = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal(title, 'Synthetic pizza and soda');
      setVal(carbs, '135');
    })()`);
    await sleep(150);
    await tab1.clickButtonByText('Save changes');
    await tab1.waitForText('Saved manual edit to meal_aug21_a');

    await tab1.eval(`document.getElementById('tab-experiment').click()`);
    await tab1.waitForText('Inconclusive');
    await tab1.waitForText('2 of 3 valid pairs');
    await tab1.eval(`document.querySelector('[data-testid="exp-pair-3"]').click()`);
    await tab1.waitForText('Pair 3 · Excluded');
    await tab1.eval(`document.querySelector('.exp-more').open = true`);
    await tab1.waitForText('Excluded (meal)');
    await tab1.waitForText('Synthetic pizza and soda');
    await tab1.screenshotFullPage(
      path.join(screenshotsDir, '1d-experiment-meal-mismatch.png')
    );

    if (tab1.pageErrors.length > 0 || tab1.consoleErrors.length > 0) {
      throw new Error(
        `Browser errors detected! pageErrors=${JSON.stringify(tab1.pageErrors)}, consoleErrors=${JSON.stringify(tab1.consoleErrors)}`
      );
    }

    tab1.close();
    console.log('CHROMIUM E2E REHEARSAL + ALL 3 REGRESSION FIXES + RESPONSIVE AUDIT PASSED!');
    console.log(JSON.stringify({ auditReport }, null, 2));
  } finally {
    chromeProc.kill('SIGTERM');
    serverProc.kill('SIGTERM');
    await sleep(300);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('CHROMIUM VERIFICATION FAILED:', err);
  process.exit(1);
});
