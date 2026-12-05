const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const EXT = path.resolve(__dirname, '../extension');
const MOCK = fs.readFileSync(path.join(__dirname, 'mock2.html'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(require('os').tmpdir(), 'irt-profile-')), {
    channel: 'chromium', executablePath: process.env.IRT_CHROMIUM || undefined, // IRT_CHROMIUM: another Chromium if Playwright's is missing headless: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--lang=en']
  });
  await ctx.route('https://www.inoreader.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: MOCK }));
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const results = [];
  const check = (name, cond, extra = '') => results.push(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`);
  const send = (a) => sw.evaluate((x) => irtSendToTab(null, { type: 'irt', action: x }), a);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const getLog = () => page.evaluate(() => window.__log);
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const groupInDialog = () => page.evaluate(() => {
    const g = document.querySelector('#article_dialog [data-irt="inline"]');
    return !!g && g.previousElementSibling && g.previousElementSibling.classList.contains('icon-article_topbar_text_to_speech');
  });

  await page.goto('https://www.inoreader.com/x');
  await page.waitForSelector('[data-irt="inline"]', { timeout: 5000 });
  check('D1 buttons right after TTS button in dialog', await groupInDialog());
  check('D1 French UI forced (Chrome in English)', /File TTS/.test(await page.$eval('[data-irt="inline"]', (g) => g.textContent)));
  check('D1 not inside card link', !(await page.$('.article_magazine a [data-irt]')));
  check('D1 list items get row buttons (they open the article first)', (await page.$$('.article_magazine [data-irt="row"]')).length === 3
    && !(await page.$('.article_magazine [data-irt="inline"]')));

  // Queue: mobilize, menu item "Add to playlist with text-to-speech", unstar, next button
  await page.click('#article_dialog [data-irt-action="queue"]');
  await sleep(4000);
  let log = await getLog();
  check('D2 queue flow', eq(log, ['mobilize:201', 'menu:open', 'queue:201:full', 'star:201:false', 'next']), JSON.stringify(log));
  await sleep(1800);
  check('D3 buttons re-appear on next article', await groupInDialog() &&
    (await page.$eval('#article_dialog [data-irt="inline"]', (g) => g.closest('#article_dialog').innerHTML.includes('article_full_contents_202'))));

  // Click the re-injected button works
  await page.click('#article_dialog [data-irt-action="play"]');
  await sleep(3500);
  log = await getLog();
  check('D4 play on article 2', eq(log.slice(5), ['mobilize:202', 'listen:202:full']), JSON.stringify(log.slice(5)));

  // Diagnostic must not close the dialog (no Escape)
  const diag = await send('diagnose');
  fs.writeFileSync(path.join(__dirname, 'diag2.txt'), diag.text || '');
  log = await getLog();
  check('D5 diag kept dialog open', !log.includes('escape') && !!(await page.$('#article_dialog')), JSON.stringify(log.slice(7)));
  check('D5 diag finds menu item + listen + next', /Add to playlist with text-to-speech/.test(diag.text) && /listen: div/.test(diag.text) && /next: a/.test(diag.text));

  // Summary: whole box, read sequentially chunk after chunk
  const spoken = await sw.evaluate(() => new Promise((resolve) => {
    const out = [];
    const origSpeak = chrome.tts.speak;
    chrome.tts.speak = (text, opts) => { out.push(text); setTimeout(() => opts.onEvent && opts.onEvent({ type: 'end' }), 50); };
    chrome.tts.isSpeaking = (cb) => cb(false);
    irtSendToTab(null, { type: 'irt', action: 'summary' });
    setTimeout(() => { chrome.tts.speak = origSpeak; resolve(out); }, 2000);
  }));
  const all = spoken.join(' ');
  check('D6 summary: every line read, in order', spoken.length >= 2 && /orbite basse/.test(all) && /Dernière ligne/.test(all) && all.indexOf('orbite') < all.indexOf('Dernière'), JSON.stringify(spoken));
  check('D6 summary: no article body', !/Contenu complet/.test(all));
  check('D6 summary: prompt name not read', !/My prompt/i.test(all) && !/Copier|Supprimer/.test(all));
  check('D6 summary button in box', !!(await page.$('.ai_box [data-irt="summary"]')));

  console.log(results.join('\n'));
  console.log('page errors:', errors.length ? errors : 'none');
  await ctx.close();
})().catch((e) => { console.error(e); process.exit(1); });
