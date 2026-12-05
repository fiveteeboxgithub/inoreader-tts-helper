/* Inoreader TTS Helper — content script running on inoreader.com.
   Drives Inoreader's own UI: load full content, add to the TTS queue (or listen now),
   remove the star, go to the next article. Reads the AI summary with Chrome TTS. */
(() => {
  if (window.__irtLoaded) return;
  window.__irtLoaded = true;

  const t = irtT;
  let settings = { ...IRT_DEFAULTS };
  let busy = false;

  /* ---------- Detection rules (English + French UI) ---------- */

  const RX = {
    full: /full[\s_-]*(content|article|text)|mobili[sz]|readability|contenu complet|tout le contenu|article complet|texte int[ée]gral|charger le contenu|load all content/i,
    fullActive: /original|feed content|contenu (d.origine|original|du flux)|hide full|masquer|show less/i,
    listen: /listen|text[\s_-]*to[\s_-]*speech|\btts\b|[ée]couter|lecture vocale|synth[èe]se vocale|read aloud|voix haute|headphone|speaker/i,
    queue: /queue|playlist|file d.attente|ajouter [àa] la (file|liste)|liste d.?[ée]coute|liste de lecture|up next|play next|lire ensuite|[ée]couter ensuite|[ée]couter plus tard|listen later/i,
    readLater: /read later|lire plus tard/i,
    translate: /translat|tradui/i,
    stopPause: /\b(pause|stop)\b|arr[êe]ter/i,
    star: /star(?!t)|favori|[ée]toile|read[\s_-]*later|lire plus tard/i,
    next: /next article|article suivant/i,
    summaryHeading: /^(ai[\s-]*)?(summary|r[ée]sum[ée])(\s+(ia|ai|by\b.*|par\b.*))?\s*:?$|^inoreader intelligence|^tl;?dr\s*:?$/i
  };

  const SEL_KEYS = {
    full: 'selFullContent', listen: 'selListen', queue: 'selQueue',
    star: 'selStar', next: 'selNext', translate: 'selTranslate'
  };

  const CLICKABLE_SEL = [
    'button', 'a', '[role="button"]', '[role="menuitem"]', '[role="menuitemcheckbox"]',
    '[onclick]', '[tabindex]', '[title]', '[aria-label]', '[data-tooltip]',
    '[class*="btn"]', '[class*="button"]', '[class*="icon"]'
  ].join(',');
  const CLICK_ROOT_SEL = 'button, a, [role="button"], [role="menuitem"], [role="menuitemcheckbox"], [onclick]';
  const SIDEBAR_SEL = '#tree, #tree_pane, #side_nav, #subscriptions_tree, [id*="sidebar" i], [class*="sidebar" i], [class*="tree_" i]';
  const SUMMARY_SEL = '[class*="summar" i], [id*="summar" i], [class*="intelligence" i], [id*="intelligence" i], [class*="tldr" i], [data-testid*="summar" i], [class*="ai-" i], [class*="ai_" i]';

  /* ---------- Small helpers ---------- */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clsOf = (el) => (typeof el.className === 'string' ? el.className : (el.className && el.className.baseVal) || '');
  const short = (s, n = 140) => (s.length > n ? s.slice(0, n) + '…' : s);

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }

  function isEditable(el) {
    return !!el && (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName));
  }

  function labelOf(el) {
    const parts = [];
    const attrs = ['aria-label', 'title', 'data-title', 'data-tooltip', 'data-original-title',
      'data-bs-original-title', 'data-tippy-content', 'alt', 'name', 'id'];
    for (const a of attrs) {
      const v = el.getAttribute && el.getAttribute(a);
      if (v) parts.push(v);
    }
    const txt = (el.textContent || '').trim().replace(/\s+/g, ' ');
    if (txt && txt.length <= 40) parts.push(txt);
    parts.push(clsOf(el));
    let i = 0;
    for (const c of el.querySelectorAll('i, span, svg, img, use')) {
      if (c.closest('[data-irt]')) continue;
      if (++i > 6) break;
      parts.push(clsOf(c));
      for (const a of ['title', 'alt', 'href', 'xlink:href', 'aria-label']) {
        const v = c.getAttribute(a);
        if (v) parts.push(v);
      }
    }
    return parts.filter(Boolean).join(' | ');
  }

  let scopeCache = []; // last result of getArticleScopes()

  // A "sidebar" ancestor only counts if it does not also wrap the current article
  // (Inoreader puts classes like "...sidebar..." on high-level layout containers).
  function inSidebar(el) {
    const side = el.closest(SIDEBAR_SEL);
    return !!side && !scopeCache.some((s) => side.contains(s));
  }

  function isExcluded(el) {
    if (el.closest('[data-irt]')) return true;
    if (inSidebar(el)) return true;
    if (el.closest('.article_content')) return true; // links inside the article body
    if (el.tagName === 'A') {
      const href = el.getAttribute('href') || '';
      if (/^https?:/i.test(href)) {
        try {
          if (!/(^|\.)inoreader\.com$/i.test(new URL(href, location.href).hostname)) return true;
        } catch (e) { /* ignore */ }
      }
    }
    return false;
  }

  function candidates(scope) {
    const set = new Set();
    scope.querySelectorAll(CLICKABLE_SEL).forEach((el) => {
      const root = el.closest(CLICK_ROOT_SEL) || el;
      set.add(scope.contains(root) ? root : el);
    });
    const list = [...set].filter((el) => isVisible(el) && !isExcluded(el));
    // Drop containers (toolbars) that hold several controls: they are not buttons themselves.
    return list.filter((el) => {
      let inner = 0;
      for (const o of list) {
        if (o !== el && el.contains(o) && ++inner >= 2) return false;
      }
      return true;
    });
  }

  function matchKind(kind, el) {
    const lab = labelOf(el);
    switch (kind) {
      case 'queue': return RX.queue.test(lab) && !RX.readLater.test(lab);
      case 'listen': return RX.listen.test(lab) && !RX.queue.test(lab) && !RX.stopPause.test(lab);
      case 'full': return RX.full.test(lab);
      case 'star': return RX.star.test(lab) && !RX.queue.test(lab) && !RX.listen.test(lab);
      case 'next': return RX.next.test(lab);
      case 'translate': return RX.translate.test(lab);
      default: return false;
    }
  }

  function queryCustom(selector, scopes) {
    if (!selector) return null;
    try {
      for (const s of [...scopes, document]) {
        if (!s) continue;
        const el = [...s.querySelectorAll(selector)].find(isVisible);
        if (el) return el;
      }
    } catch (e) {
      console.warn('[IRT] invalid selector', selector, e);
    }
    return null;
  }

  /* Selectors seen in the real Inoreader web app (2026). Tried before the heuristics. */
  function articleId(scopes) {
    for (const s of scopes) {
      if (s.getAttribute('data-aid')) return s.getAttribute('data-aid');
    }
    for (const s of scopes) {
      const el = s.querySelector('[data-aid], [data-article-id], [id^="mobilize_button_"], [id^="famo_"], [id^="article_full_contents_"]');
      if (!el) continue;
      const id = el.getAttribute('data-aid') || el.getAttribute('data-article-id') || (el.id.match(/\d+$/) || [''])[0];
      if (id) return id;
    }
    const m = scopes[0] && (scopes[0].id || '').match(/^article_(\d+)$/);
    return m ? m[1] : '';
  }

  // The element that carries Inoreader's data-* state (data-fav, data-mobilized…).
  function articleEl(scopes = getArticleScopes()) {
    for (const s of scopes) if (s.hasAttribute('data-aid')) return s;
    const aid = articleId(scopes);
    return (aid && document.getElementById('article_' + aid)) || null;
  }

  function knownControl(kind, scopes) {
    const aid = articleId(scopes);
    const sels = {
      full: [aid && `#mobilize_button_${aid}`, '[class*="icon-article_topbar_mobilize"]'],
      listen: ['[class*="icon-article_topbar_text_to_speech"]'],
      star: ['.star_img', '[class*="icon-article_topbar_read_later"]'],
      translate: [aid && `#translate_button_${aid}`, '[class*="icon-article_topbar_translate"]'],
      more: [aid && `#famo_${aid}`, '.article_footer_buttons[class*="icon-article_topbar_more_menu"]', aid && `#amo_${aid}`]
    }[kind] || [];
    for (const sel of sels.filter(Boolean)) {
      for (const s of scopes) {
        const el = [...s.querySelectorAll(sel)].find(isVisible);
        if (el) return el;
      }
    }
    return null;
  }

  function findControl(kind, scopes) {
    const custom = queryCustom(settings[SEL_KEYS[kind]], scopes);
    if (custom) return custom;
    const known = knownControl(kind, scopes.filter((s) => s !== document.body));
    if (known) return known;
    for (const scope of scopes) {
      if (!scope) continue;
      let found = candidates(scope).filter((el) => matchKind(kind, el));
      found = found.filter((el) => !found.some((o) => o !== el && o.contains(el)));
      if (found.length) return found[0];
    }
    return null;
  }

  /* ---------- Current article ---------- */

  function mostVisible(list) {
    let best = null;
    let bestArea = 0;
    for (const el of list) {
      const r = el.getBoundingClientRect();
      const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
      if (h * w > bestArea) { bestArea = h * w; best = el; }
    }
    return best;
  }

  function outermost(list) {
    const uniq = [...new Set(list)].filter(isVisible);
    return uniq.filter((el) => !uniq.some((o) => o !== el && o.contains(el)));
  }

  const ROW_ID = /^article_\d+$/;
  const BODY_SEL = '.article_content, .article_full_contents, [id^="article_full_contents_"], [id^="article_contents_inner_"]';

  // A row of a list whose article is not open: it only shows a title or an excerpt.
  // Card lists (saved pages, feeds, search) still mark such rows "article_expanded",
  // and keep "article_current" on them once the article is closed.
  function isListRow(el) {
    if (!ROW_ID.test(el.id)) return false;
    const bar = el.querySelector('.saved-row-actions');
    if (bar && isVisible(bar)) return true;
    return !el.matches(BODY_SEL) && ![...el.querySelectorAll(BODY_SEL)].some(isVisible);
  }

  function computeArticleScopes() {
    if (settings.selArticle) {
      try {
        const els = outermost([...document.querySelectorAll(settings.selArticle)]);
        if (els.length) return els;
      } catch (e) { /* invalid selector, fall back */ }
    }
    // The opened article (dialog) first, then the current item of the list.
    const current = outermost([
      ...document.querySelectorAll('#article_dialog, .article_current, [class*="article_current"]')
    ]).filter((el) => !isListRow(el)).sort((a, b) => (b.id === 'article_dialog') - (a.id === 'article_dialog'));
    if (current.length) return current;
    const expanded = outermost([
      ...document.querySelectorAll('.article_expanded, [class*="article_expanded"], .article_full_contents, [class*="article_full_contents"]')
    ]).filter((el) => !isListRow(el));
    const best = mostVisible(expanded);
    return best ? [best] : [];
  }

  function getArticleScopes() {
    scopeCache = computeArticleScopes();
    return scopeCache;
  }

  // Inoreader stores article state in data-* attributes (data-fav, data-mobilized…).
  function articleData(name) {
    const a = articleEl();
    return a ? a.getAttribute('data-' + name) : null;
  }

  function contentLength() {
    const s = getArticleScopes()[0];
    return s ? (s.innerText || '').length : 0;
  }

  /* ---------- Keyboard shortcuts of Inoreader ---------- */

  function pressKey(key) {
    if (!key) return false;
    const active = document.activeElement;
    if (isEditable(active)) {
      toast(t('toastFocusInput'), 'error');
      return false;
    }
    const target = active && active !== document.body ? active : document.body;
    const single = key.length === 1;
    const upper = key.toUpperCase();
    const code = /^[a-z]$/i.test(key) ? 'Key' + upper : /^\d$/.test(key) ? 'Digit' + key : key;
    const downCode = single ? upper.charCodeAt(0) : ({ Space: 32, Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38 }[key] || 0);
    const pressCode = single ? key.charCodeAt(0) : downCode;
    const base = { key, code, bubbles: true, cancelable: true, composed: true, view: window };
    target.dispatchEvent(new KeyboardEvent('keydown', { ...base, keyCode: downCode, which: downCode }));
    if (single) {
      target.dispatchEvent(new KeyboardEvent('keypress', { ...base, keyCode: pressCode, which: pressCode, charCode: pressCode }));
    }
    target.dispatchEvent(new KeyboardEvent('keyup', { ...base, keyCode: downCode, which: downCode }));
    return true;
  }

  /* ---------- Steps ---------- */

  function isActiveControl(el) {
    if (el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-checked') === 'true') return true;
    if (/(^|[\s_-])(active|selected|checked|toggled|is-on)([\s_-]|$)/i.test(clsOf(el))) return true;
    const text = [el.getAttribute('title'), el.getAttribute('aria-label'), el.getAttribute('data-tooltip')].join(' ');
    return RX.fullActive.test(text);
  }

  async function waitForLengthChange(before, timeoutMs) {
    const start = Date.now();
    let last = before;
    let stable = 0;
    let changed = false;
    const wasMobilized = articleData('mobilized');
    while (Date.now() - start < timeoutMs) {
      await sleep(250);
      if (wasMobilized === '0' && articleData('mobilized') === '1') {
        await sleep(400); // let Inoreader finish rendering
        return contentLength();
      }
      const len = contentLength();
      if (!changed && Math.abs(len - before) > Math.max(30, before * 0.03)) changed = true;
      if (changed) {
        stable = Math.abs(len - last) <= Math.max(10, last * 0.01) ? stable + 1 : 0;
        if (stable >= 3) return len;
      }
      last = len;
    }
    return changed ? last : null;
  }

  function triggerFullContent() {
    const btn = findControl('full', [...getArticleScopes(), document.body]);
    if (btn) { btn.click(); return true; }
    return pressKey(settings.keyFullContent);
  }

  // Real full-content state of the web app: class "mobilized" on #article_contents_inner_<id>
  // (set as soon as the button is clicked, removed if loading fails) and "loading" on the button.
  // The data-mobilized attribute is not updated. null when this markup is absent.
  function mobilizeState() {
    const aid = articleId(getArticleScopes());
    const inner = aid && document.getElementById('article_contents_inner_' + aid);
    if (!inner) return null;
    const btn = document.getElementById('mobilize_button_' + aid);
    return { btn, full: inner.classList.contains('mobilized'), loading: !!btn && btn.classList.contains('loading') };
  }

  // Returns 'already' | 'loaded' | 'failed'
  async function ensureMobilized() {
    const start = Date.now();
    let clickedAt = 0;
    while (Date.now() - start < settings.fullContentTimeoutMs) {
      const st = mobilizeState();
      if (!st) return 'failed';
      if (!st.loading) {
        if (st.full) {
          if (!clickedAt) return 'already';
          await sleep(500); // let Inoreader finish rendering
          return 'loaded';
        }
        if (!clickedAt) {
          const btn = st.btn || findControl('full', getArticleScopes());
          if (!btn) return 'failed';
          btn.click();
          clickedAt = Date.now();
        } else if (Date.now() - clickedAt > 1500) {
          return 'failed';
        }
      }
      await sleep(250);
    }
    return 'failed';
  }

  // Returns 'already' | 'loaded' | 'nochange' (not confirmed) | 'failed' (known not to be loaded)
  async function ensureFullContent() {
    if (articleData('mobilizable') === '0') return 'nochange';
    if (mobilizeState()) return ensureMobilized();
    if (articleData('mobilized') === '1') return 'already';
    const btn = findControl('full', [...getArticleScopes(), document.body]);
    if (articleData('mobilized') == null && btn && isActiveControl(btn)) return 'already';
    const before = contentLength();
    if (!triggerFullContent()) return 'nochange';
    const after = await waitForLengthChange(before, settings.fullContentTimeoutMs);
    if (articleData('mobilized') === '1') return 'loaded';
    if (after == null) return 'nochange';
    if (after < before * 0.9) {
      // The text got shorter: full content was probably already shown and we toggled it off.
      triggerFullContent();
      const again = await waitForLengthChange(after, settings.fullContentTimeoutMs);
      return again != null && again >= before * 0.9 ? 'already' : 'nochange';
    }
    return 'loaded';
  }

  // Returns { el, starred: true | false | null }
  function starState(scopes) {
    let hint = null;
    for (const s of scopes) {
      if (/(^|[\s_-])(starred|is[-_]starred|article_starred)([\s_-]|$)/i.test(clsOf(s))) hint = true;
    }
    // Inoreader: data-fav="1" on the article = starred / "Read later".
    const art = articleEl(scopes);
    const fav = art ? art.getAttribute('data-fav') : null;
    if (fav === '1' || fav === '0') hint = fav === '1';

    const el = findControl('star', scopes);
    if (!el) return { el: null, starred: hint };

    // The button reflects the live state better than data-fav (which may not be refreshed).
    const pressed = el.getAttribute('aria-pressed') || el.getAttribute('aria-checked');
    if (pressed === 'true') return { el, starred: true };
    if (pressed === 'false') return { el, starred: false };

    const tips = [el.getAttribute('title'), el.getAttribute('aria-label'), el.getAttribute('data-tooltip'),
      el.getAttribute('data-original-title')].filter(Boolean).join(' ');
    if (/unstar|remove (from )?star|un-star|(remove|supprimer|retirer|enlever)\s+(de|des|du|from)(\s|$)|ne plus/i.test(tips)) return { el, starred: true };
    if (/add (a )?star|star (this|article)|(ajouter|add)\s+(à|a|aux|to)(\s|$)|mettre en favori|marquer (comme|en) favori/i.test(tips)) return { el, starred: false };

    const text = (el.textContent || '').trim();
    if (/^star_(border|outline)$/i.test(text)) return { el, starred: false };
    if (/^star$/i.test(text)) return { el, starred: true };

    const classes = [clsOf(el), ...[...el.querySelectorAll('*')].slice(0, 6).map(clsOf)].join(' ');
    if (/read_later_full|icon-yellow/i.test(classes)) return { el, starred: true };
    if (/(star|read_later)[\w-]*(empty|outline|border|off|line)\b|(^|[\s_-])(empty|outline)([\s_-]|$)/i.test(classes)) return { el, starred: false };
    if (/star[\w-]*(full|fill|filled|solid|active|on|yellow|gold)\b|(^|[\s_-])(starred|active|selected|checked|is-active|toggled)([\s_-]|$)/i.test(classes)) {
      return { el, starred: true };
    }
    return { el, starred: hint };
  }

  // Returns 'notstarred' | 'unstarred' | 'unknown' | 'failed'
  async function unstarIfNeeded() {
    const st = starState(getArticleScopes());
    if (st.starred === false) return 'notstarred';
    if (st.starred == null) return 'unknown';
    if (st.el) st.el.click();
    else if (!pressKey(settings.keyStar)) return 'unknown';
    await sleep(700);
    return starState(getArticleScopes()).starred === true ? 'failed' : 'unstarred';
  }

  /* ---------- Translation (Inoreader Pro "Translate article" button) ---------- */

  function articleLang() {
    const own = articleData('lang');
    if (own) return own.toLowerCase();
    for (const s of getArticleScopes()) {
      const el = s.querySelector('[id^="article_full_contents_"][lang], .article_full_contents[lang]');
      if (el) return el.getAttribute('lang').toLowerCase();
    }
    return '';
  }

  function contentSnapshot() {
    const s = getArticleScopes()[0];
    if (!s) return '';
    const c = s.querySelector('.article_content') || s;
    return (c.innerText || '').slice(0, 3000);
  }

  // Returns 'already' | 'same' | 'translated' | 'nobutton' | 'timeout'
  async function ensureTranslated() {
    const target = String(settings.translateTo || 'fr').toLowerCase().split('-')[0];
    if (articleData('translated') === '1') return 'already';
    const lang = articleLang().split('-')[0];
    if (lang && lang === target) return 'same';
    const btn = findControl('translate', getArticleScopes());
    if (!btn) return 'nobutton';
    const before = contentSnapshot();
    btn.click();
    const start = Date.now();
    while (Date.now() - start < settings.translateTimeoutMs) {
      await sleep(300);
      if (articleData('translated') === '1') { await sleep(500); return 'translated'; }
      const snap = contentSnapshot();
      if (snap && snap !== before) {
        // Wait until the translated text stops changing.
        let last = snap;
        for (let i = 0; i < 20; i++) {
          await sleep(400);
          const now = contentSnapshot();
          if (now === last) break;
          last = now;
        }
        return 'translated';
      }
    }
    return 'timeout';
  }

  /* ---------- Menus (the "…" menu of the article) ---------- */

  const MENU_SEL = '[role="menu"], [class*="menu" i], [class*="dropdown" i], [class*="popover" i], [class*="context" i], [class*="popup" i]';

  function visibleMenus() {
    return [...document.querySelectorAll(MENU_SEL)].filter((m) => isVisible(m) && !m.closest('[data-irt]'));
  }

  // Clicks `opener` and returns the elements that became visible (the opened menu).
  async function openMenu(opener) {
    const before = new Set(visibleMenus());
    opener.click();
    await sleep(500);
    return outermost(visibleMenus().filter((m) => !before.has(m) && !m.contains(opener)));
  }

  // Never use Escape here: in Inoreader it also closes the opened article.
  async function closeMenu(opener, menus) {
    if (!menus.some(isVisible)) return;
    opener.click();
    await sleep(250);
    menus.filter(isVisible).forEach((m) => m.classList.remove('show'));
  }

  function menuItems(menu) {
    return outermost([...menu.querySelectorAll('li, a, button, [role="menuitem"], .dropdown-item')].filter(isVisible));
  }

  // Clicks the deepest element holding the matching text, so the click bubbles through every level.
  function clickDeep(el, rx) {
    let target = el;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (rx.test(walker.currentNode.nodeValue)) { target = walker.currentNode.parentElement; break; }
    }
    target.click();
  }

  // Finds the "add to TTS queue" control: in the article, then in its "…" menu
  // ("Add to playlist with text-to-speech"). Never searches the whole page,
  // to avoid clicking an unrelated "Playlist" link.
  async function findQueueControl() {
    const scopes = getArticleScopes();
    const custom = queryCustom(settings.selQueue, scopes);
    if (custom) return { el: custom };
    const inArticle = findControl('queue', scopes);
    if (inArticle) return { el: inArticle };
    const more = knownControl('more', scopes);
    if (!more) return null;
    const menus = await openMenu(more);
    for (const m of menus) {
      const item = menuItems(m).find((it) => RX.queue.test(labelOf(it)) && !RX.readLater.test(labelOf(it)));
      if (item) return { el: item, deep: true };
    }
    await closeMenu(more, menus);
    // Inoreader hides "Add to playlist with text-to-speech" once the article is in the playlist.
    const tts = knownControl('listen', getArticleScopes());
    if (menus.length && tts && /active/i.test(clsOf(tts))) return { already: true };
    return null;
  }

  function goNext() {
    const scopes = getArticleScopes();
    const btn = queryCustom(settings.selNext, scopes) || findControl('next', [...scopes, document.body]);
    if (btn) { btn.click(); return true; }
    return pressKey(settings.keyNext);
  }

  /* ---------- List rows ---------- */

  // Opens the article of a list row. True only once the current article is that row's one,
  // so an action can never run on another article.
  async function openRow(row) {
    const aid = articleId([row]);
    if (!aid) return false;
    const isOpen = () => {
      const s = getArticleScopes();
      return s.length > 0 && articleId(s) === aid;
    };
    if (!isOpen()) {
      const target = row.querySelector('.saved-row-head [class*="title" i], .saved-row-head a, a[class*="title_link" i]') || row;
      for (const type of ['mousedown', 'mouseup']) {
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
      }
      target.click();
    }
    const start = Date.now();
    while (Date.now() - start < 6000) {
      if (isOpen()) {
        await sleep(800); // let Inoreader finish rendering
        return isOpen();
      }
      await sleep(200);
    }
    return false;
  }

  /* ---------- Main actions ---------- */

  // `row`: list row whose button was clicked (the article is opened first).
  async function runArticleAction(action, row) {
    if (busy) { toast(t('toastBusy'), 'warn'); return { ok: false, error: 'busy' }; }
    busy = true;
    const done = [];
    const warnings = [];
    try {
      if (row) {
        toast(t('toastOpening'), 'info', 0);
        if (!(await openRow(row))) {
          toast(t('toastOpenFailed'), 'error', 9000);
          return { ok: false, error: 'openFailed' };
        }
      }
      if (!getArticleScopes().length) {
        toast(t('toastNoArticle'), 'error');
        return { ok: false, error: 'noArticle' };
      }

      if (settings.loadFullContent) {
        toast(t('toastLoadingFull'), 'info', 0);
        const r = await ensureFullContent();
        if (r === 'failed') {
          // Stop here: queuing only the feed's excerpt is not what was asked.
          toast(t('toastFullFailed'), 'error', 9000);
          return { ok: false, error: 'fullContent' };
        }
        if (r === 'nochange') warnings.push(t('toastFullNotConfirmed'));
      }

      if (action === 'queueTranslate') {
        toast(t('toastTranslating'), 'info', 0);
        const r = await ensureTranslated();
        if (r === 'translated') done.push(t('toastTranslated'));
        else if (r === 'same' || r === 'already') done.push(t('toastNoTranslationNeeded'));
        else {
          // Stop here: an untranslated article in the queue is not what was asked.
          toast(t(r === 'nobutton' ? 'toastNoTranslate' : 'toastTranslateTimeout'), 'error', 9000);
          return { ok: false, error: 'translate-' + r };
        }
      }

      const kind = action === 'play' ? 'listen' : 'queue';
      let btn = null;
      let deep = false;
      let already = false;
      if (kind === 'queue') {
        const q = await findQueueControl();
        btn = q && q.el;
        deep = !!(q && q.deep);
        already = !!(q && q.already);
      } else {
        btn = findControl('listen', getArticleScopes());
      }
      if (already) {
        done.push(t('toastAlreadyQueued'));
      } else if (!btn) {
        toast(t(kind === 'queue' ? 'toastQueueNotFound' : 'toastListenNotFound'), 'error', 9000);
        return { ok: false, error: kind + 'NotFound' };
      } else {
        if (deep) clickDeep(btn, RX.queue); else btn.click();
        done.push(t(kind === 'queue' ? 'toastQueued' : 'toastPlaying'));
      }
      await sleep(500);

      if (settings.unstar) {
        const r = await unstarIfNeeded();
        if (r === 'unstarred') done.push(t('toastUnstarred'));
        else if (r === 'unknown') warnings.push(t('toastStarUnknown'));
        else if (r === 'failed') warnings.push(t('toastUnstarFailed'));
      }

      const next = action === 'play' ? settings.nextAfterPlay : settings.nextAfterQueue;
      if (row) {
        // Back to the list (Escape closes the article), except while listening: it could stop playback.
        if (action !== 'play') {
          await sleep(300);
          pressKey('Escape');
        }
      } else if (next) {
        await sleep(300);
        if (goNext()) done.push(t('toastNext'));
      }

      toast([done.join(' · '), ...warnings].filter(Boolean).join('\n'), warnings.length ? 'warn' : 'success');
      return { ok: true, done, warnings };
    } catch (e) {
      console.error('[IRT]', e);
      toast(String(e), 'error');
      return { ok: false, error: String(e) };
    } finally {
      busy = false;
    }
  }

  /* ---------- AI summary ---------- */

  function findSummary(scopes, withBody = true) {
    const custom = queryCustom(settings.selSummary, scopes);
    if (custom) return custom;
    // Inoreader (2026): .ai_summary_in_article > header (prompt name, copy, delete) + .ai_summary_body + tools.
    for (const sc of scopes) {
      const body = [...sc.querySelectorAll('.ai_summary_body')].find(isVisible);
      if (body) return body;
    }
    const articleLen = scopes[0] ? (scopes[0].innerText || '').length : Infinity;
    const roots = withBody ? [...scopes, document.body] : scopes;
    for (const root of roots) {
      if (!root) continue;
      const boxes = outermost([...root.querySelectorAll(SUMMARY_SEL)].filter((el) => {
        if (el.closest('[data-irt]') || inSidebar(el)) return false;
        const len = (el.innerText || '').trim().length;
        return len >= 40 && len < Math.max(articleLen * 0.9, 41);
      }));
      if (boxes.length === 1) return boxes[0];
      if (boxes.length > 1) {
        // Several summary parts (paragraphs, bullet points…): take their common container.
        let common = boxes[0].parentElement;
        while (common && !boxes.every((b) => common.contains(b))) common = common.parentElement;
        const partsLen = boxes.reduce((n, b) => n + (b.innerText || '').length, 0);
        if (common && (common.innerText || '').length <= partsLen * 1.5 + 200) return common;
        return boxes.reduce((a, b) => ((b.innerText || '').length > (a.innerText || '').length ? b : a));
      }

      const heads = [...root.querySelectorAll('h1, h2, h3, h4, h5, h6, strong, b, header, div, span, p')]
        .filter((h) => h.children.length <= 2 && RX.summaryHeading.test((h.textContent || '').trim()) && isVisible(h));
      for (const h of heads) {
        let box = h.parentElement;
        while (box && box !== root && (box.innerText || '').trim().length - (h.textContent || '').length < 40) {
          box = box.parentElement;
        }
        if (box && (box.innerText || '').length < Math.max(articleLen * 0.9, 41)) return box;
      }
    }
    return null;
  }

  // Text of the summary only: its bullet points / paragraphs, without the header
  // (name of the AI prompt, copy / delete icons…).
  function extractText(box) {
    const clone = box.cloneNode(true);
    clone.querySelectorAll('button, [role="button"], svg, script, style, select, textarea, input, [data-irt]').forEach((n) => n.remove());
    const clean = (l) => l.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').replace(/\s+/g, ' ').trim();
    const finish = (lines) => lines.map(clean).filter(Boolean)
      .map((l) => (/[.!?…:;]$/.test(l) ? l : l + '.'))
      .join(' ');

    // 1) Bullet points and paragraphs, when the summary has some.
    const all = [...clone.querySelectorAll('li, p')];
    const parts = all.filter((el) => !all.some((o) => o !== el && o.contains(el)));
    const partsText = parts.map((el) => el.textContent || '');
    if (partsText.join('').trim().length >= 20) return finish(partsText);

    // 2) Otherwise the whole box, minus header-like rows.
    clone.querySelectorAll('[class*="header" i], [class*="title" i], [class*="prompt" i], [class*="toolbar" i], [class*="actions" i], header')
      .forEach((n) => { if ((n.textContent || '').trim().length < 80) n.remove(); });
    clone.querySelectorAll('div, br, h1, h2, h3, h4, h5, h6').forEach((n) => n.after(document.createTextNode('\n')));
    return finish((clone.textContent || '').split('\n'));
  }


  // Inoreader keeps the summaries as JSON in data-summaries (HTML in "summary", prompt name apart).
  function summaryFromData() {
    try {
      const list = JSON.parse(articleData('summaries') || 'null');
      if (!Array.isArray(list) || !list.length) return '';
      const latest = list.reduce((a, b) => (Number(b.added_on) > Number(a.added_on) ? b : a));
      const doc = new DOMParser().parseFromString(String(latest.summary || ''), 'text/html');
      return extractText(doc.body);
    } catch (e) {
      return '';
    }
  }

  // Speed chosen in Inoreader's audio player (0.75× to 2×), kept by Inoreader in localStorage.
  function inoreaderRate() {
    try {
      const r = Number(JSON.parse(localStorage.getItem('ino-player') || '{}').playbackRate);
      if (r >= 0.25 && r <= 4) return r;
    } catch (e) { /* ignore */ }
    const audio = document.getElementById('audio-element-big');
    return audio && audio.playbackRate >= 0.25 && audio.playbackRate <= 4 ? audio.playbackRate : 1;
  }

  async function readSummary() {
    const scopes = getArticleScopes();
    const box = findSummary(scopes);
    const domText = box ? extractText(box) : '';
    const dataText = summaryFromData();
    const text = dataText.length > domText.length ? dataText : domText;
    if (text.length < 20) { toast(t('toastNoSummary'), 'error'); return { ok: false, error: 'noSummary' }; }
    const langEl = (box || scopes[0] || document.documentElement).closest('[lang]');
    const lang = (langEl && langEl.getAttribute('lang')) || document.documentElement.lang || navigator.language;
    const r = await chrome.runtime.sendMessage({ type: 'irt-speak', text, lang, inoRate: inoreaderRate() });
    if (r && r.stopped) toast(t('toastStopped'), 'info');
    else if (r && r.ok) toast(t('toastSpeaking') + (r.rate ? ' (' + irtFmtRate(r.rate) + ')' : '') + '\n' + t('toastSpeakingHint'), 'success');
    else toast(t('toastTtsError'), 'error');
    return r;
  }

  /* ---------- Diagnostic (copied by the user from the popup) ---------- */

  function describe(el) {
    if (!el) return '—';
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    const c = clsOf(el).trim();
    if (c) s += '.' + c.split(/\s+/).slice(0, 6).join('.');
    return s;
  }

  function sanitizedHTML(el, max) {
    if (!el) return '—';
    const clone = el.cloneNode(true);
    clone.querySelectorAll('script, style, [data-irt]').forEach((n) => n.remove());
    clone.querySelectorAll('.article_content').forEach((n) => { n.innerHTML = '[article body removed]'; });
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    texts.forEach((n) => { if (n.nodeValue.trim().length > 60) n.nodeValue = '[…]'; });
    clone.querySelectorAll('*').forEach((n) => {
      for (const a of [...n.attributes]) {
        if (a.value.length > 150) n.setAttribute(a.name, a.value.slice(0, 150) + '…');
        if (a.name === 'src' || a.name === 'srcset') n.setAttribute(a.name, '…');
      }
    });
    return short(clone.outerHTML.replace(/\s{2,}/g, ' '), max);
  }

  async function diagnose() {
    const L = [];
    L.push('Inoreader TTS Helper diagnostic v' + chrome.runtime.getManifest().version);
    L.push('Host: ' + location.host + ' | UI lang: ' + (document.documentElement.lang || '?'));
    const scopes = getArticleScopes();
    L.push('Article scopes: ' + (scopes.map((s) => describe(s) + ' (text ' + (s.innerText || '').length + ')').join(' || ') || 'NONE'));
    if (scopes[0]) {
      L.push('Article data: ' + ['aid', 'fav', 'mobilized', 'mobilizable', 'lang', 'translated', 'translations', 'summarizable', 'summaries', 'media-url']
        .map((k) => k + '=' + scopes[0].getAttribute('data-' + k)).join(' '));
    }
    const ttsBtn = knownControl('listen', scopes);
    if (ttsBtn) L.push('TTS button: ' + sanitizedHTML(ttsBtn, 600));

    // Content of the article's "…" menu (opened then closed again).
    const more = knownControl('more', scopes);
    L.push('', '--- "…" menu of the article ---');
    if (more) {
      const menus = await openMenu(more);
      if (!menus.length) L.push('(no menu detected after click)');
      for (const m of menus) {
        L.push('menu: ' + describe(m));
        const items = [...m.querySelectorAll('li, a, button, [role="menuitem"], [onclick], [class*="item" i]')].filter(isVisible);
        outermost(items).slice(0, 40).forEach((it) => L.push('  ' + describe(it) + ' :: ' + short(labelOf(it))));
      }
      await closeMenu(more, menus);
    } else {
      L.push('(no "…" button found)');
    }
    for (const kind of ['full', 'listen', 'queue', 'star', 'next', 'translate']) {
      const el = findControl(kind, kind === 'star' ? scopes : [...scopes, document.body]);
      L.push(kind + ': ' + describe(el) + (el ? ' :: ' + short(labelOf(el)) : ''));
    }
    L.push('starred: ' + starState(scopes).starred);
    const sum = findSummary(scopes);
    L.push('summary: ' + describe(sum) + (sum ? ' (text ' + (sum.innerText || '').length + ')' : ''));
    if (sum) L.push('summary text (page): ' + short(extractText(sum), 300));
    L.push('summary text (data-summaries): ' + (short(summaryFromData(), 300) || '—'));
    L.push('Inoreader player speed: ' + inoreaderRate() + ' | summary speed: ' + irtFmtRate(irtSpeechRate(settings, inoreaderRate())));
    L.push('summary highlight: ' + (view ? view.ranges.filter(Boolean).length + '/' + view.ranges.length + ' sentences found in the page'
      : ttsState && ttsState.state !== 'idle' ? 'sentences not found in the page' : 'not reading') + (HL ? '' : ' (no CSS Highlight API)')
      + ' | mode ' + settings.ttsHighlight + (readingKey ? ' | voice word events: ' + (wordsSeen ? 'yes' : 'none yet') : ''));
    const sumCands = [...document.querySelectorAll(SUMMARY_SEL)].filter((el) => isVisible(el) && !el.closest('[data-irt]'));
    L.push('summary candidates: ' + (sumCands.slice(0, 15).map((el) => describe(el) + '(' + (el.innerText || '').trim().length + ')').join(' , ') || 'none'));

    const seen = new Set();
    L.push('', '--- Controls in article ---');
    for (const s of scopes) {
      for (const el of candidates(s).slice(0, 120)) {
        seen.add(el);
        L.push(describe(el) + ' :: ' + short(labelOf(el)));
      }
    }
    L.push('', '--- Other relevant controls in page ---');
    const anyRx = (lab) => RX.full.test(lab) || RX.listen.test(lab) || RX.queue.test(lab) || RX.star.test(lab) || RX.next.test(lab);
    const ZONE = '[class*="player" i], [id*="player" i], [class*="audio" i], [class*="tts" i], [class*="speech" i], [class*="toolbar" i], [id*="toolbar" i]';
    candidates(document.body)
      .filter((el) => !seen.has(el) && (anyRx(labelOf(el)) || el.closest(ZONE)))
      .slice(0, 40)
      .forEach((el) => L.push(describe(el) + ' :: ' + short(labelOf(el))));

    const anchor = findControl('star', scopes) || findControl('listen', scopes);
    L.push('', '--- Article toolbar HTML ---');
    L.push(sanitizedHTML(anchor && anchor.parentElement ? anchor.parentElement.parentElement || anchor.parentElement : scopes[0], 6000));
    L.push('', '--- Audio player / playlist elements ---');
    const players = [...document.querySelectorAll('[id*="audio_player" i], [class*="audio_player" i], [id*="playlist" i], [class*="playlist" i], [id*="tts" i], audio')]
      .filter((el) => el.id !== 'audio_player_tab' && !el.closest('#audio_player_tab'));
    outermost(players.filter(isVisible)).slice(0, 5).forEach((p) => L.push(sanitizedHTML(p, 2500)));
    const hidden = players.filter((p) => !isVisible(p)).slice(0, 10);
    if (hidden.length) L.push('hidden: ' + hidden.map(describe).join(' , '));
    L.push('', '--- Summary HTML ---');
    L.push(sanitizedHTML(sum, 3000));
    return L.join('\n');
  }

  /* ---------- Page UI: buttons and toast ---------- */

  let toastEl = null;
  let toastTimer = null;

  function toast(message, type = 'info', ms = 5000) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'irt-toast';
      toastEl.setAttribute('data-irt', 'toast');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.className = 'irt-show irt-' + type;
    clearTimeout(toastTimer);
    if (ms) toastTimer = setTimeout(() => { toastEl.className = ''; }, ms);
  }

  // Clicks are handled by one delegated listener (see "Wiring"): this also works for
  // copies of our buttons that Inoreader may clone when it moves its toolbar around.
  function makeButton(action, labelKey, titleKey) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'irt-btn';
    b.textContent = t(labelKey);
    b.title = t(titleKey);
    b.setAttribute('data-irt-action', action);
    return b;
  }

  function makeGroup(where) {
    const g = document.createElement('span');
    g.className = 'irt-group irt-' + where;
    g.setAttribute('data-irt', where);
    g.append(
      makeButton('queue', 'btnQueue', 'btnQueueTitle'),
      makeButton('queueTranslate', 'btnQueueTr', 'btnQueueTrTitle'),
      makeButton('play', 'btnPlay', 'btnPlayTitle')
    );
    if (where === 'float') g.append(makeButton('summary', 'btnSummary', 'btnSummaryTitle'));
    return g;
  }

  // Inline buttons go right after Inoreader's "Listen" button (else after the star),
  // never inside a link or button.
  // One anchor per visible toolbar of the current article: Inoreader can show the same
  // article in several places (list row, reading pane, sticky toolbar copy…).
  function inlineAnchors(scopes) {
    const out = [];
    for (const s of scopes) {
      const tts = [...s.querySelectorAll('[class*="icon-article_topbar_text_to_speech"]')].filter(isVisible);
      if (tts.length) { out.push(...tts); continue; }
      const other = findControl('star', [s]) || findControl('listen', [s]);
      if (other) out.push(other);
    }
    return [...new Set(out)];
  }

  const hostOf = (anchor) => (anchor.parentElement && anchor.parentElement.closest('a, button')) || anchor;

  function injectInline(scopes) {
    const hosts = [...new Set(inlineAnchors(scopes).map(hostOf))];
    // Drop groups that are no longer right after one of the toolbars.
    document.querySelectorAll('[data-irt="inline"]').forEach((g) => {
      if (!hosts.includes(g.previousElementSibling)) g.remove();
    });
    for (const h of hosts) {
      const next = h.nextElementSibling;
      if (!(next && next.matches('[data-irt="inline"]'))) h.insertAdjacentElement('afterend', makeGroup('inline'));
    }
    return hosts.length > 0;
  }

  // One group per closed list row, revealed on hover (see content.css).
  function injectRows() {
    for (const row of document.querySelectorAll('[id^="article_"]')) {
      if (!ROW_ID.test(row.id)) continue;
      const old = row.querySelector('[data-irt="row"]');
      if (!isListRow(row)) { if (old) old.remove(); continue; }
      if (old) continue;
      const star = row.querySelector('[id^="article_read_later_btn_"]');
      const bar = row.querySelector('.saved-row-actions') || (star && star.parentElement);
      if (bar) bar.prepend(makeGroup('row'));
    }
  }

  // The list row holding a row button, else null.
  function rowOf(button) {
    let el = button.closest('[data-irt="row"]');
    while (el && !ROW_ID.test(el.id)) el = el.parentElement;
    return el;
  }

  function injectSummaryButton(scopes) {
    const box = findSummary(scopes, false);
    if (!box || box.querySelector('[data-irt="summary"]')) return;
    const wrap = document.createElement('span');
    wrap.className = 'irt-group irt-summary';
    wrap.setAttribute('data-irt', 'summary');
    wrap.append(makeButton('summary', 'btnSummary', 'btnSummaryTitle'));
    box.prepend(wrap);
  }

  let floatEl = null;
  function toggleFloating(show) {
    if (show && !floatEl) {
      floatEl = makeGroup('float');
      document.body.appendChild(floatEl);
    }
    if (floatEl) floatEl.style.display = show ? '' : 'none';
  }

  /* Control bar of the AI summary reading (bottom of the page), driven by the service worker. */
  const TTS_ICONS = { ttsPrev: '⏮', ttsNext: '⏭', ttsStop: '■', pause: '⏸', resume: '▶' };
  let ttsBar = null;

  function iconButton(action, icon, titleKey) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'irt-btn';
    b.textContent = icon + '︎'; // text glyph, not an emoji
    b.title = t(titleKey);
    b.setAttribute('aria-label', t(titleKey));
    b.setAttribute('data-irt-action', action);
    return b;
  }

  function showTtsBar(st) {
    if (!st || st.state === 'idle') {
      if (ttsBar) ttsBar.remove();
      ttsBar = null;
      return;
    }
    if (!ttsBar || !ttsBar.isConnected) {
      ttsBar = document.createElement('div');
      ttsBar.className = 'irt-group irt-ttsbar';
      ttsBar.setAttribute('data-irt', 'ttsbar');
      const count = document.createElement('span');
      count.className = 'irt-count';
      ttsBar.append(
        iconButton('ttsPrev', TTS_ICONS.ttsPrev, 'ttsPrev'),
        iconButton('ttsToggle', TTS_ICONS.pause, 'ttsPause'),
        iconButton('ttsNext', TTS_ICONS.ttsNext, 'ttsNext'),
        iconButton('ttsStop', TTS_ICONS.ttsStop, 'ttsStop'),
        count
      );
      document.body.appendChild(ttsBar);
    }
    const paused = st.state === 'paused';
    const toggle = ttsBar.querySelector('[data-irt-action="ttsToggle"]');
    toggle.textContent = (paused ? TTS_ICONS.resume : TTS_ICONS.pause) + '︎';
    toggle.title = t(paused ? 'ttsResume' : 'ttsPause');
    toggle.setAttribute('aria-label', toggle.title);
    ttsBar.querySelector('.irt-count').textContent = Math.min(st.index + 1, st.total) + '/' + st.total + ' · ' + irtFmtRate(st.rate);
  }

  /* Reading highlighted in the summary with the CSS Custom Highlight API (Inoreader's DOM is left as is).
     Modes (option ttsHighlight): word (word being said, its sentence lighter; only with voices that send
     word events, else the sentence) | sentence | line (bullet or paragraph) | none.
     A click on a sentence reads from there. */
  const HL = typeof Highlight === 'function' && typeof CSS !== 'undefined' && !!CSS.highlights;
  const WORD = /[\p{L}\p{N}]/u;
  let ttsState = null;   // last state sent by the service worker
  let view = null;       // { el, key, ranges, map, starts, sentences, lines } for the summary box (null if not found)
  let shown = null;      // { name, range }: sentence or line highlighted now
  let wordIndex = -1;    // sentence whose word is highlighted
  let wordsSeen = false; // the voice sends word events (current reading)
  let readingKey = '';
  let hoverIndex = -1;

  // Letters and digits only: the spoken text lost the emoji and got final dots, the page has other spaces.
  function wordChars(s) {
    let out = '';
    for (const c of s) if (WORD.test(c)) out += c;
    return out;
  }

  function buildView(el, sentences) {
    let text = '';
    const map = []; // for each code unit of `text`: [text node, start, end]
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && n.parentElement.closest('[data-irt], button, svg, script, style')
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const s = n.data;
      for (let i = 0; i < s.length;) {
        const c = String.fromCodePoint(s.codePointAt(i));
        if (WORD.test(c)) {
          text += c;
          for (let k = 0; k < c.length; k++) map.push([n, i, i + c.length]);
        }
        i += c.length;
      }
    }
    let from = 0;
    const starts = []; // position of each sentence in `text` (-1 if not found)
    const ranges = sentences.map((sentence) => {
      const w = wordChars(sentence);
      const at = w ? text.indexOf(w, from) : -1;
      starts.push(at);
      if (at < 0) return null;
      from = at + w.length;
      const [startNode, startOff] = map[at];
      const [endNode, , lastEnd] = map[at + w.length - 1];
      let endOff = lastEnd;
      while (endOff < endNode.data.length && /[.!?…:;,»")\]]/.test(endNode.data[endOff])) endOff++; // final punctuation
      const r = document.createRange();
      r.setStart(startNode, startOff);
      r.setEnd(endNode, endOff);
      return r;
    });
    return { el, key: sentences.join('\n'), ranges, map, starts, sentences, lines: [] };
  }

  // Word said by the voice: `charIndex` / `length` in the spoken sentence, mapped through the letters and digits.
  function wordRange(i, charIndex, length) {
    const sentence = view && view.sentences[i];
    if (!sentence || !(view.starts[i] >= 0) || !(charIndex >= 0) || charIndex >= sentence.length) return null;
    const word = length > 0 ? sentence.substr(charIndex, length)
      : (sentence.slice(charIndex).match(/^[\p{L}\p{N}\p{M}'’_-]+/u) || [''])[0];
    const k = wordChars(sentence.slice(0, charIndex)).length;
    const n = wordChars(word).length;
    if (!n || k + n > wordChars(sentence).length) return null; // e.g. the final dot added to a bullet
    const [startNode, startOff] = view.map[view.starts[i] + k];
    const [endNode, , endOff] = view.map[view.starts[i] + k + n - 1];
    const r = document.createRange();
    r.setStart(startNode, startOff);
    r.setEnd(endNode, endOff);
    return r;
  }

  // Bullet or paragraph that holds sentence i.
  function lineRange(i) {
    const r = view.ranges[i];
    if (!r) return null;
    if (!view.lines[i]) {
      const start = r.startContainer.parentElement;
      const line = (start && start.closest('li, p, h1, h2, h3, h4, h5, h6')) || view.el;
      const lr = document.createRange();
      lr.selectNodeContents(view.el.contains(line) ? line : view.el);
      view.lines[i] = lr;
    }
    return view.lines[i];
  }

  // Inoreader may redraw the summary: rebuild the ranges when their nodes left the page.
  function currentView(st) {
    const key = st.sentences.join('\n');
    const alive = (r) => !r || (r.startContainer.isConnected && r.endContainer.isConnected);
    if (view && view.key === key && view.el.isConnected && view.ranges.every(alive)) return view;
    clearView();
    const el = findSummary(getArticleScopes());
    const v = el ? buildView(el, st.sentences) : null;
    view = v && v.ranges.some(Boolean) ? v : null;
    return view;
  }

  function clearView() {
    if (view) view.el.removeAttribute('data-irt-hover');
    view = null;
    setHover(-1);
  }

  function setHighlight(name, range, priority = 0) {
    if (!HL) return;
    if (!range) { CSS.highlights.delete(name); return; }
    const h = new Highlight(range);
    h.priority = priority;
    CSS.highlights.set(name, h);
  }

  function syncHighlight() {
    const st = ttsState;
    const v = st && st.state !== 'idle' && Array.isArray(st.sentences) ? currentView(st) : null;
    if (!v) clearView();
    const mode = settings.ttsHighlight;
    const speaking = !!v && st.state === 'speaking';
    const range = !v || mode === 'none' ? null : mode === 'line' ? lineRange(st.index) : v.ranges[st.index];
    // Word mode: the sentence gets lighter once the voice has sent word events (paused: full sentence).
    const name = mode === 'word' && wordsSeen && speaking ? 'irt-tts-soft' : 'irt-tts';
    if (!range || !shown || shown.range !== range || shown.name !== name) {
      if (shown) setHighlight(shown.name, null);
      if (range) setHighlight(name, range, 1);
      shown = range ? { name, range } : null;
    }
    if (wordIndex >= 0 && !(speaking && mode === 'word' && wordIndex === st.index)) {
      wordIndex = -1;
      setHighlight('irt-tts-word', null);
    }
  }

  function onTtsState(st) {
    ttsState = st || null;
    const key = st && Array.isArray(st.sentences) ? st.sentences.join('\n') : '';
    if (key !== readingKey) { readingKey = key; wordsSeen = false; } // new summary: voice not known yet
    showTtsBar(st);
    syncHighlight();
  }

  function onTtsWord(m) {
    const st = ttsState;
    if (!st || st.state !== 'speaking' || m.index !== st.index || settings.ttsHighlight !== 'word' || !currentView(st)) return;
    const r = wordRange(m.index, Number(m.charIndex), Number(m.length) || 0);
    if (!r) return;
    wordIndex = m.index;
    setHighlight('irt-tts-word', r, 2);
    if (!wordsSeen) { wordsSeen = true; syncHighlight(); }
  }

  function sentenceAt(x, y) {
    if (!view) return -1;
    return view.ranges.findIndex((r) => r && [...r.getClientRects()]
      .some((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom));
  }

  function setHover(i) {
    if (i === hoverIndex) return;
    hoverIndex = i;
    setHighlight('irt-tts-hover', view && i >= 0 ? view.ranges[i] : null);
    if (view) view.el.toggleAttribute('data-irt-hover', i >= 0);
  }

  const inSummaryText = (e) => view && e.target.closest && view.el.contains(e.target) && !e.target.closest('a[href], button, [data-irt]');
  let hoverFrame = 0;
  document.addEventListener('mousemove', (e) => {
    if (!view || hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      setHover(inSummaryText(e) ? sentenceAt(e.clientX, e.clientY) : -1);
    });
  }, { passive: true });
  document.addEventListener('click', (e) => {
    if (e.button !== 0 || !inSummaryText(e)) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return; // the user is selecting text
    const i = sentenceAt(e.clientX, e.clientY);
    if (i >= 0) chrome.runtime.sendMessage({ type: 'irt-tts-cmd', cmd: 'ttsGoto', index: i }).catch(() => {});
  }, true);

  function removeAllUI() {
    document.querySelectorAll('[data-irt="inline"], [data-irt="row"], [data-irt="summary"], [data-irt="float"]')
      .forEach((g) => g.remove());
    floatEl = null;
  }

  function refreshUI() {
    try {
      const mode = settings.buttonMode;
      const scopes = getArticleScopes();
      // Remove groups left in articles that are no longer current.
      document.querySelectorAll('[data-irt="inline"], [data-irt="summary"]').forEach((g) => {
        const unwanted = mode === 'none' || (g.dataset.irt === 'inline' && mode === 'floating');
        if (unwanted || !scopes.some((s) => s.contains(g))) g.remove();
      });
      if (mode === 'auto' || mode === 'inline') injectRows();
      if (mode === 'none' || !scopes.length) { toggleFloating(false); return; }
      let inlineOk = false;
      if (mode === 'auto' || mode === 'inline') inlineOk = injectInline(scopes);
      injectSummaryButton(scopes);
      toggleFloating(mode === 'floating' || (mode === 'auto' && !inlineOk));
      if (ttsState && ttsState.state !== 'idle') syncHighlight();
    } catch (e) {
      console.warn('[IRT] refreshUI', e);
    }
  }

  let refreshTimer = null;
  const isOurs = (n) => n && n.nodeType === 1 && !!n.closest('[data-irt]');
  const observer = new MutationObserver((muts) => {
    if (muts.every((m) => isOurs(m.target) || (m.addedNodes.length && [...m.addedNodes].every(isOurs)))) return;
    if (refreshTimer) return; // throttle: Inoreader mutates the page often
    refreshTimer = setTimeout(() => { refreshTimer = null; refreshUI(); }, 400);
  });

  /* ---------- Wiring ---------- */

  function handle(action, row) {
    if (action === 'queue' || action === 'play' || action === 'queueTranslate') return runArticleAction(action, row);
    if (action === 'summary') return readSummary();
    if (/^tts(Prev|Toggle|Next|Stop)$/.test(action)) return chrome.runtime.sendMessage({ type: 'irt-tts-cmd', cmd: action });
    if (action === 'diagnose') return diagnose().then((text) => ({ ok: true, text }));
    return Promise.resolve({ ok: false, error: 'unknownAction' });
  }

  const stopEvent = (e) => {
    if (e.target.closest && e.target.closest('[data-irt-action]')) e.stopPropagation();
  };
  document.addEventListener('mousedown', stopEvent, true);
  document.addEventListener('mouseup', stopEvent, true);
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-irt-action]');
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    handle(b.getAttribute('data-irt-action'), rowOf(b));
  }, true);

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'irt-tts') { onTtsState(msg); return false; }
    if (msg && msg.type === 'irt-tts-word') { onTtsWord(msg); return false; }
    if (!msg || msg.type !== 'irt') return false;
    if (msg.action === 'diagnose') {
      diagnose().then(
        (text) => sendResponse({ ok: true, text }),
        (e) => sendResponse({ ok: false, error: String(e) })
      );
      return true;
    }
    // Answer right away: the popup may close before the action ends.
    handle(msg.action);
    sendResponse({ ok: true, started: true });
    return false;
  });

  chrome.storage.onChanged.addListener(async () => {
    settings = await irtLoadSettings();
    await irtInitLang(settings.uiLang);
    removeAllUI();
    refreshUI();
  });

  irtLoadSettings().then(async (s) => {
    settings = s;
    await irtInitLang(settings.uiLang);
    refreshUI();
    chrome.runtime.sendMessage({ type: 'irt-tts-get' }).then(onTtsState, () => {});
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    setInterval(refreshUI, 1500); // safety net when Inoreader swaps articles without visible mutations
  });
})();
