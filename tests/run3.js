// Card lists ("Saved" pages, feeds, search): buttons on every row.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const EXT = path.resolve(__dirname, '../extension');
const MOCK = fs.readFileSync(path.join(__dirname, 'mock3.html'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const userDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'irt-profile-'));
  const ctx = await chromium.launchPersistentContext(userDir, {
    channel: 'chromium', executablePath: process.env.IRT_CHROMIUM || undefined, // IRT_CHROMIUM: another Chromium if Playwright's is missing
    headless: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--lang=fr']
  });
  await ctx.route('https://www.inoreader.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: MOCK }));

  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const results = [];
  const check = (name, cond, extra = '') => results.push(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`);
  const send = (action) => sw.evaluate((a) => irtSendToTab(null, { type: 'irt', action: a }), action);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const getLog = () => page.evaluate(() => window.__log);
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const rowBtn = (id, action) => `#article_${id} [data-irt="row"] [data-irt-action="${action}"]`;
  const toast = () => page.$eval('#irt-toast', (t) => t.textContent);

  await page.goto('https://www.inoreader.com/starred');
  await page.waitForSelector('[data-irt="row"]', { timeout: 5000 });
  await sleep(1800);
  check('L1 one group per row, nothing else', (await page.$$('.article [data-irt="row"]')).length === 3
    && (await page.$$('[data-irt="inline"], [data-irt="float"]')).length === 0);
  const opacity = (id) => page.$eval(`#article_${id} [data-irt="row"]`, (g) => getComputedStyle(g).opacity);
  await page.hover('#article_302');
  check('L2 visible on the hovered row only', (await opacity(302)) === '1' && (await opacity(301)) === '0');

  await send('queue');
  await sleep(1500);
  check('L3 shortcut without open article does nothing', eq(await getLog(), []) && /Aucun article ouvert/.test(await toast()));

  await page.hover('#article_302');
  await page.click(rowBtn(302, 'queue'));
  await sleep(5000);
  let log = await getLog();
  check('L4 queue from row, then back to the list', eq(log, ['open:302', 'mobilize:302', 'queue:302:full', 'star:302:false', 'escape']), JSON.stringify(log));

  await page.hover('#article_303');
  await page.click(rowBtn(303, 'play'));
  await sleep(4500);
  log = await getLog();
  check('L5 listen from row keeps the article open', eq(log.slice(5), ['open:303', 'mobilize:303', 'listen:303:full', 'star:303:false']), JSON.stringify(log.slice(5)));

  await page.goto('https://www.inoreader.com/starred');
  await page.waitForSelector('[data-irt="row"]');
  await page.evaluate(() => { window.__brokenOpen = true; });
  await page.hover('#article_301');
  await page.click(rowBtn(301, 'queue'));
  await sleep(7000);
  log = await getLog();
  check('L6 article not opened -> nothing done', eq(log, ['open:301']) && /ne s.est pas ouvert/.test(await toast()), JSON.stringify(log));

  const scenario = async (flags, waitMs) => {
    await page.goto('https://www.inoreader.com/starred');
    await page.waitForSelector('[data-irt="row"]');
    await page.evaluate((f) => { Object.assign(window, f); if (f.__preFull) articles[0].full = true; }, flags);
    await page.hover('#article_301');
    await page.click(rowBtn(301, 'queue'));
    await sleep(waitMs);
    return getLog();
  };

  log = await scenario({ __slowFull: 6000 }, 11000);
  check('L7 slow full content is awaited', eq(log, ['open:301', 'mobilize:301', 'queue:301:full', 'star:301:false', 'escape']), JSON.stringify(log));
  log = await scenario({ __preFull: true }, 5000);
  check('L8 already full -> not toggled off', eq(log, ['open:301', 'queue:301:full', 'star:301:false', 'escape']), JSON.stringify(log));
  log = await scenario({ __failFull: true }, 6000);
  check('L9 full content unavailable -> not queued, star kept', eq(log, ['open:301', 'mobilize:301']) && /Contenu complet non charg/.test(await toast()), JSON.stringify(log));

  // Feed and search pages: "magazine" cards.
  await page.goto('https://www.inoreader.com/all_articles');
  await page.waitForSelector('[data-irt="row"]', { timeout: 5000 });
  await sleep(1800);
  const groups = async () => [(await page.$$('.article_magazine [data-irt="row"]')).length,
    (await page.$$('[data-irt="inline"], [data-irt="float"]')).length];
  const initial = await groups();
  check('M1 one group per closed card, nothing else', eq(initial, [3, 0]), JSON.stringify(initial));
  await send('queue');
  await sleep(1500);
  check('M2 no open article -> excerpt never queued', eq(await getLog(), []), JSON.stringify(await getLog()));
  await page.hover('#article_302');
  await page.click(rowBtn(302, 'queue'));
  await sleep(5000);
  log = await getLog();
  const full302 = ['open:302', 'mobilize:302', 'queue:302:full', 'star:302:false', 'escape'];
  check('M3 queue from a card loads the full article first', eq(log, full302), JSON.stringify(log));
  await send('queue');
  await sleep(1500);
  const after = await groups();
  check('M4 closed card kept "current" is ignored', eq(await getLog(), full302) && eq(after, [3, 0]), JSON.stringify([await getLog(), after]));

  console.log(results.join('\n'));
  console.log('page errors:', errors.length ? errors : 'none');
  await ctx.close();
})().catch((e) => { console.error(e); process.exit(1); });
