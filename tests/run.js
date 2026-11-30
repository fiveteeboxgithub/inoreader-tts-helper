const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const EXT = path.resolve(__dirname, '../extension');
const MOCK = fs.readFileSync(path.join(__dirname, 'mock.html'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const userDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'irt-profile-'));
  const ctx = await chromium.launchPersistentContext(userDir, {
    channel: 'chromium',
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

  // S1: queue via the "…" menu, starred article
  await page.goto('https://www.inoreader.com/article/x?mode=menu');
  await page.waitForSelector('[data-irt="inline"] [data-irt-action="queue"]', { timeout: 5000 });
  check('S1 inline group next to TTS button', await page.$eval('[data-irt="inline"]', (g) => !!g.closest('.article_current') && g.previousElementSibling.classList.contains('icon-article_topbar_text_to_speech')));
  await page.click('[data-irt="inline"] [data-irt-action="queue"]');
  await sleep(4000);
  let log = await getLog();
  check('S1 log', eq(log, ['mobilize:101', 'menu:open', 'queue:101:full', 'star:101:false', 'next']), JSON.stringify(log));
  check('S1 toast', /file TTS · retiré des favoris · article suivant/.test(await page.$eval('#irt-toast', (t) => t.textContent)));

  // S1b: next article (not starred) through the shortcut path
  await send('queue');
  await sleep(4000);
  log = await getLog();
  check('S1b log', eq(log.slice(5), ['mobilize:102', 'menu:open', 'queue:102:full', 'next']), JSON.stringify(log.slice(5)));

  // S2: listen now
  await page.goto('https://www.inoreader.com/article/x?mode=menu');
  await page.waitForSelector('[data-irt="inline"]');
  await send('play');
  await sleep(3500);
  log = await getLog();
  check('S2 log', eq(log, ['mobilize:101', 'listen:101:full', 'star:101:false']), JSON.stringify(log));

  // S3: already mobilized -> no click on mobilize
  await page.goto('https://www.inoreader.com/article/x?mode=menu');
  await page.waitForSelector('[data-irt="inline"]');
  await page.evaluate(() => { articles[0].full = true; render(); });
  await sleep(600);
  await send('queue');
  await sleep(3000);
  log = await getLog();
  check('S3 log', eq(log, ['menu:open', 'queue:101:full', 'star:101:false', 'next']), JSON.stringify(log));

  // S4: no queue item anywhere -> nothing else must happen
  await page.goto('https://www.inoreader.com/article/x?mode=nomenu');
  await page.waitForSelector('[data-irt="inline"]');
  await send('queue');
  await sleep(4000);
  log = await getLog();
  check('S4 log (stops, menu closed, star kept)', eq(log, ['mobilize:101', 'menu:open', 'menu:close']), JSON.stringify(log));
  check('S4 error toast', /introuvable/.test(await page.$eval('#irt-toast', (t) => t.textContent)));

  // S5: diagnostic
  await page.goto('https://www.inoreader.com/article/x?mode=menu');
  await page.waitForSelector('[data-irt="inline"]');
  const diag = await send('diagnose');
  fs.writeFileSync(path.join(__dirname, 'diag.txt'), (diag && diag.text) || JSON.stringify(diag));
  check('S5 diag', diag && diag.ok && /Article data: aid=101 fav=1 mobilized=0/.test(diag.text) && /Add to playlist with text-to-speech/.test(diag.text)
    && /listen: div/.test(diag.text) && /star: div/.test(diag.text) && /full: div#mobilize_button_101/.test(diag.text));
  log = await getLog();
  check('S5 diag left no menu open', eq(log, ['menu:open', 'menu:close']), JSON.stringify(log));

  // S6: summary
  const spoken = await sw.evaluate(() => new Promise((resolve) => {
    const out = [];
    const orig = chrome.tts.speak;
    chrome.tts.speak = (text) => out.push(text);
    chrome.tts.isSpeaking = (cb) => cb(false);
    irtSendToTab(null, { type: 'irt', action: 'summary' });
    setTimeout(() => { chrome.tts.speak = orig; resolve(out); }, 1500);
  }));
  const sp = spoken.join(' ');
  check('S6 summary (longest source, no prompt name, no tools, no emoji)', /Point deux du résumé stocké/.test(sp) && /Anecdote/.test(sp) && !/My prompt|Copier|utile|commentaire|💡/.test(sp), JSON.stringify(spoken));

  // S7: same article queued twice -> "already in queue", still unstars (next disabled here)
  await sw.evaluate(() => chrome.storage.sync.set({ buttonMode: 'auto', nextAfterQueue: false }));
  await page.goto('https://www.inoreader.com/article/x?mode=menu');
  await page.waitForSelector('[data-irt="inline"]');
  await send('queue');
  await sleep(4000);
  await page.evaluate(() => { articles[0].starred = true; render(); });
  await sleep(300);
  await send('queue');
  await sleep(3000);
  log = await getLog();
  const t7 = await page.$eval('#irt-toast', (t) => t.textContent);
  check('S7 already queued -> unstar anyway', eq(log, ['mobilize:101', 'menu:open', 'queue:101:full', 'star:101:false', 'menu:open', 'menu:close', 'star:101:false']), JSON.stringify(log));
  check('S7 toast', /Déjà dans la file TTS/.test(t7), JSON.stringify(t7));

  // S8: buttons on both toolbars of the current article (normal + sticky copy)
  await sw.evaluate(() => chrome.storage.sync.set({ nextAfterQueue: true }));
  await page.goto('https://www.inoreader.com/article/x?mode=menu');
  await page.waitForSelector('[data-irt="inline"]');
  await sleep(1800);
  const groupCount = await page.$$eval('.article_current [data-irt="inline"]', (g) => g.length);
  check('S8 one group per toolbar (2)', groupCount === 2, String(groupCount));
  check('S8 three buttons per group', (await page.$$eval('.article_current [data-irt="inline"]:first-of-type .irt-btn', (b) => b.length)) >= 3);

  // S9: translated queue on an English article
  await page.click('.article_current .article_footer:not(.sticky_copy *) [data-irt-action="queueTranslate"]');
  await sleep(6000);
  log = await getLog();
  check('S9 translate then queue', eq(log, ['mobilize:101', 'translate:101', 'menu:open', 'queue:101:full', 'star:101:false', 'next']), JSON.stringify(log));
  check('S9 toast', /traduit/.test(await page.$eval('#irt-toast', (t) => t.textContent)));

  // S10: French article -> no translation
  await send('queueTranslate');
  await sleep(4000);
  log = await getLog();
  check('S10 French article not translated', eq(log.slice(6), ['mobilize:102', 'menu:open', 'queue:102:full', 'next']), JSON.stringify(log.slice(6)));

  console.log(results.join('\n'));
  console.log('page errors:', errors.length ? errors : 'none');
  await ctx.close();
})().catch((e) => { console.error(e); process.exit(1); });
