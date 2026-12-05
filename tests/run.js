const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const EXT = path.resolve(__dirname, '../extension');
const MOCK = fs.readFileSync(path.join(__dirname, 'mock.html'), 'utf8');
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

  // S6: summary. Fake Chrome voice in the service worker: records the utterances;
  // "end" is sent automatically (auto) or by the test.
  const fake = (auto) => sw.evaluate((auto) => {
    self.__real = self.__real || { speak: chrome.tts.speak, stop: chrome.tts.stop };
    self.__said = [];
    chrome.tts.speak = (text, o) => {
      self.__said.push({ text, rate: o.rate, o });
      if (auto) setTimeout(() => o.onEvent({ type: 'end' }), 20);
    };
    chrome.tts.stop = () => {};
  }, auto);
  const said = () => sw.evaluate(() => self.__said.map((u) => ({ text: u.text, rate: u.rate })));
  await fake(true);
  await send('summary');
  await sleep(1500);
  const spoken = (await said()).map((u) => u.text);
  const sp = spoken.join(' ');
  check('S6 summary (longest source, no prompt name, no tools, no emoji), one sentence per utterance', /Point deux du résumé stocké/.test(sp) && /Anecdote/.test(sp) && !/My prompt|Copier|utile|commentaire|💡/.test(sp)
    && spoken.length === 3 && !(await page.$('[data-irt="ttsbar"]')), JSON.stringify(spoken));

  // S6b/c: summary speed = own speed × speed of Inoreader's player (kept in localStorage "ino-player")
  await page.evaluate(() => localStorage.setItem('ino-player', JSON.stringify({ volume: 100, playbackRate: 1.5 })));
  const firstRate = async (s) => {
    await sw.evaluate((s) => chrome.storage.sync.set(s), s);
    await fake(true);
    await send('summary');
    await sleep(1200);
    return ((await said())[0] || {}).rate;
  };
  const rFollow = await firstRate({ ttsRate: 1.2, ttsFollowInoreader: true });
  const rOwn = await firstRate({ ttsRate: 1.2, ttsFollowInoreader: false });
  check('S6b summary speed: own × Inoreader player, or own only', eq([rFollow, rOwn], [1.8, 1.2]), JSON.stringify([rFollow, rOwn]));
  await fake(false);
  const live = await sw.evaluate(async () => {
    await chrome.storage.sync.set({ ttsRate: 1, ttsFollowInoreader: true });
    await speakToggle({ text: 'Une phrase assez longue pour remplir un morceau de texte. '.repeat(12), lang: 'fr', inoRate: 2 }, null);
    await chrome.storage.sync.set({ ttsRate: 1.5 });
    await new Promise((r) => setTimeout(r, 200));
    self.__said[0].o.onEvent({ type: 'end' });
    stopSpeaking();
    return self.__said.map((u) => u.rate);
  });
  check('S6c speed changed while reading applies to the next sentence', eq(live, [2, 3]), JSON.stringify(live));

  // S6d: previous / next sentence, pause / resume
  await fake(false);
  const nav = await sw.evaluate(async () => {
    await chrome.storage.sync.set({ ttsRate: 1 });
    const S = ['Première phrase du résumé de test.', 'Deuxième phrase du résumé de test.', 'Troisième phrase du résumé de test.'];
    const states = [];
    const step = async (cmd) => { const r = await ttsCommand(cmd, null); states.push(r.state + ':' + r.index); };
    await speakToggle({ text: S.join(' '), lang: 'fr', inoRate: 1 }, null);
    await step('ttsNext');
    await step('ttsNext');
    await step('ttsPrev');
    await step('ttsToggle'); // pause
    self.__said[0].o.onEvent({ type: 'end' }); // event of an old utterance: ignored
    await step('ttsToggle'); // resume: the sentence starts again
    self.__said[self.__said.length - 1].o.onEvent({ type: 'end' });
    states.push(tts.state + ':' + tts.index);
    await step('ttsNext'); // past the last sentence: end
    return { said: self.__said.map((u) => S.indexOf(u.text) + 1), states };
  });
  check('S6d previous / next / pause / resume', eq(nav.said, [1, 2, 3, 2, 2, 3])
    && eq(nav.states, ['speaking:1', 'speaking:2', 'speaking:1', 'paused:1', 'speaking:1', 'speaking:2', 'idle:3']), JSON.stringify(nav));

  // S6e: control bar in the page
  await page.evaluate(() => localStorage.removeItem('ino-player'));
  await fake(false);
  await send('summary');
  await page.waitForSelector('[data-irt="ttsbar"]', { timeout: 3000 });
  const barText = () => page.$eval('[data-irt="ttsbar"] .irt-count', (c) => c.textContent);
  const bar1 = await barText();
  await page.click('[data-irt="ttsbar"] [data-irt-action="ttsNext"]');
  await sleep(400);
  const bar2 = await barText();
  await page.click('[data-irt="ttsbar"] [data-irt-action="ttsToggle"]');
  await sleep(400);
  const pausedTitle = await page.$eval('[data-irt="ttsbar"] [data-irt-action="ttsToggle"]', (b) => b.title);
  await page.click('[data-irt="ttsbar"] [data-irt-action="ttsStop"]');
  await sleep(400);
  const barGone = !(await page.$('[data-irt="ttsbar"]'));
  const barSaid = (await said()).map((u) => u.text);
  check('S6e control bar: counter, next, pause, stop', bar1 === '1/3 · 1×' && bar2 === '2/3 · 1×' && /Reprendre/.test(pausedTitle)
    && barGone && barSaid.length === 2 && /Point deux/.test(barSaid[1]), JSON.stringify({ bar1, bar2, pausedTitle, barGone, barSaid }));

  // S6f: sentence being read highlighted in the summary; hover underlines; a click (even paused) reads from there
  await page.evaluate(() => {
    document.querySelector('.ai_summary_body').innerHTML = '<ul><li>Point un du résumé stocké.</li>'
      + '<li>Point deux du résumé stocké, plus long que la version affichée.</li></ul><p>💡 Anecdote : une anecdote finale.</p>';
  });
  await fake(false);
  await send('summary');
  await page.waitForSelector('[data-irt="ttsbar"]', { timeout: 3000 });
  await sleep(300);
  const hlText = (name) => page.evaluate((n) => { const h = CSS.highlights.get(n); return h ? [...h].map(String).join('|') : null; }, name);
  const hl1 = await hlText('irt-tts');
  await page.click('[data-irt="ttsbar"] [data-irt-action="ttsToggle"]'); // pause
  await sleep(300);
  const at = await page.evaluate(() => {
    const t = [...document.querySelector('.ai_summary_body p').childNodes].find((n) => n.nodeType === 3);
    const r = document.createRange();
    r.setStart(t, t.data.indexOf('Anecdote'));
    r.setEnd(t, t.data.indexOf('Anecdote') + 8);
    const b = r.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  await page.mouse.move(at.x, at.y);
  await sleep(300);
  const hover = await hlText('irt-tts-hover');
  const pointer = await page.$eval('.ai_summary_body', (el) => getComputedStyle(el).cursor);
  await page.mouse.click(at.x, at.y);
  await sleep(400);
  const hl3 = await hlText('irt-tts');
  const bar3 = await barText();
  const last = (await said()).slice(-1)[0].text;
  await page.screenshot({ path: path.join(__dirname, 'highlight.png') });
  await page.click('[data-irt="ttsbar"] [data-irt-action="ttsStop"]');
  await sleep(400);
  const cleared = await page.evaluate(() => !CSS.highlights.has('irt-tts') && !CSS.highlights.has('irt-tts-hover'));
  check('S6f highlight, hover, click on a sentence', hl1 === 'Point un du résumé stocké.' && hover === 'Anecdote : une anecdote finale.'
    && pointer === 'pointer' && hl3 === 'Anecdote : une anecdote finale.' && bar3 === '3/3 · 1×' && last === 'Anecdote : une anecdote finale.' && cleared,
  JSON.stringify({ hl1, hover, pointer, hl3, bar3, last, cleared }));

  // S6g: word by word (the fake voice sends word events), sentence lighter; then line, none and sentence modes
  await fake(false);
  await send('summary');
  await page.waitForSelector('[data-irt="ttsbar"]', { timeout: 3000 });
  await sleep(300);
  const voice = (e) => sw.evaluate((e) => self.__said[self.__said.length - 1].o.onEvent(e), e);
  const hlNode = (name) => page.evaluate((n) => { const h = CSS.highlights.get(n); return h ? [...h][0].startContainer.nodeName : null; }, name);
  const setMode = async (m) => { await sw.evaluate((m) => chrome.storage.sync.set({ ttsHighlight: m }), m); await sleep(600); };
  const g = {};
  g.before = [await hlText('irt-tts'), await hlText('irt-tts-word')];
  await voice({ type: 'word', charIndex: 12, length: 6 });
  await sleep(200);
  g.word1 = [await hlText('irt-tts-word'), await hlText('irt-tts-soft'), await hlText('irt-tts')];
  await voice({ type: 'word', charIndex: 19, length: 0 }); // no length: the word is found in the text
  await sleep(200);
  g.word2 = await hlText('irt-tts-word');
  await voice({ type: 'end' });
  await sleep(300);
  g.next = [await hlText('irt-tts-word'), await hlText('irt-tts-soft')];
  await page.click('[data-irt="ttsbar"] [data-irt-action="ttsToggle"]'); // pause: full sentence
  await sleep(300);
  g.paused = [await hlText('irt-tts'), await hlText('irt-tts-soft')];
  await setMode('line');
  g.line = await hlNode('irt-tts');
  await setMode('none');
  g.none = [await hlText('irt-tts'), await hlText('irt-tts-soft'), await hlText('irt-tts-word')];
  await setMode('sentence');
  await page.click('[data-irt="ttsbar"] [data-irt-action="ttsToggle"]'); // resume
  await sleep(300);
  await voice({ type: 'word', charIndex: 6, length: 4 });
  await sleep(200);
  g.sentence = [await hlNode('irt-tts'), await hlText('irt-tts-word')];
  await page.click('[data-irt="ttsbar"] [data-irt-action="ttsStop"]');
  await setMode('word');
  const S2 = 'Point deux du résumé stocké, plus long que la version affichée.';
  check('S6g word by word, line, none, sentence modes', eq(g.before, ['Point un du résumé stocké.', null])
    && eq(g.word1, ['résumé', 'Point un du résumé stocké.', null]) && g.word2 === 'stocké' && eq(g.next, [null, S2])
    && eq(g.paused, [S2, null]) && g.line === 'LI' && eq(g.none, [null, null, null]) && eq(g.sentence, ['#text', null]), JSON.stringify(g));
  await sw.evaluate(() => { chrome.tts.speak = self.__real.speak; chrome.tts.stop = self.__real.stop; });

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
