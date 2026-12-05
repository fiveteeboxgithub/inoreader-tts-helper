/* Inoreader TTS Helper — shared code (content script, popup, options, service worker). */

const IRT_DEFAULTS = {
  // Language of the extension: auto (Chrome's language) | fr | en
  uiLang: 'fr',

  // Behaviour
  loadFullContent: true,      // load the full article before queuing / playing
  unstar: true,               // remove the star if the article is starred
  nextAfterQueue: true,       // go to the next article after "add to queue"
  nextAfterPlay: false,       // go to the next article after "listen now" (may stop playback)
  fullContentTimeoutMs: 20000,

  // "Queue translated" mode: translate with Inoreader's button when the article is in another language
  translateTo: 'fr',
  translateTimeoutMs: 20000,

  // Buttons on the page: auto | inline | floating | none
  buttonMode: 'auto',

  // Inoreader keyboard shortcuts used as fallback (empty = disabled)
  keyFullContent: 'w',
  keyNext: 'j',
  keyStar: '',

  // AI summary voice (Chrome TTS)
  ttsVoice: '',
  ttsRate: 1.0,               // own speed (1 = normal)
  ttsFollowInoreader: true,   // multiplied by the speed of Inoreader's audio player
  ttsHighlight: 'word',       // word (with the sentence lighter) | sentence | line (bullet / paragraph) | none

  // Advanced: CSS selectors overriding the automatic detection (empty = automatic)
  selArticle: '',
  selFullContent: '',
  selListen: '',
  selQueue: '',
  selStar: '',
  selNext: '',
  selTranslate: '',
  selSummary: ''
};

let IRT_MSGS = null; // messages of the forced language, if any

function irtT(key, subs) {
  if (IRT_MSGS && IRT_MSGS[key]) return IRT_MSGS[key].message;
  try {
    return chrome.i18n.getMessage(key, subs) || key;
  } catch (e) {
    return key;
  }
}

/* Loads the messages of a forced language (chrome.i18n always follows Chrome's language). */
async function irtInitLang(lang) {
  IRT_MSGS = null;
  if (lang !== 'fr' && lang !== 'en') return;
  try {
    if (location.protocol === 'chrome-extension:') {
      IRT_MSGS = await (await fetch(chrome.runtime.getURL(`_locales/${lang}/messages.json`))).json();
    } else {
      IRT_MSGS = await chrome.runtime.sendMessage({ type: 'irt-msgs', lang });
    }
  } catch (e) {
    IRT_MSGS = null;
  }
}

async function irtLoadSettings() {
  const stored = await chrome.storage.sync.get(IRT_DEFAULTS);
  return { ...IRT_DEFAULTS, ...stored };
}

const IRT_INOREADER_URL = /^https:\/\/([\w-]+\.)*inoreader\.com\//i;

/* Sends a message to the content script of an Inoreader tab, injecting it if needed
   (tabs opened before the extension was installed or updated). */
async function irtSendToTab(tab, msg) {
  if (!tab) {
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    tab = active;
  }
  if (!tab || !IRT_INOREADER_URL.test(tab.url || '')) {
    return { ok: false, error: 'notInoreader' };
  }
  try {
    return await chrome.tabs.sendMessage(tab.id, msg);
  } catch (e) {
    await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ['content.css'] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['shared.js', 'content.js'] });
    return await chrome.tabs.sendMessage(tab.id, msg);
  }
}

/* Diagnostic: Inoreader's own functions and jQuery click handlers related to TTS / playlist.
   Runs in the page's main world (the content script cannot see page variables). */
async function irtPageInternals() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab || !IRT_INOREADER_URL.test(tab.url || '')) return '';
  const [res] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: 'MAIN',
    func: () => {
      const out = [];
      const RX = /tts|speech|playlist|audio|queue|listen|mobiliz|read_?later|star|summar|next_art|article_next|goto_next|famo|more_menu/i;
      try {
        const fns = Object.keys(window).filter((k) => {
          try { return typeof window[k] === 'function' && RX.test(k); } catch (e) { return false; }
        }).sort();
        out.push('Globals: ' + fns.join(', '));
      } catch (e) { out.push('Globals: error ' + e); }
      try {
        const jq = window.jQuery || window.$;
        if (jq && jq._data) {
          const tts = document.querySelector('.article_current [class*="icon-article_topbar_text_to_speech"]');
          const targets = [['document', document], ['body', document.body], ['window', window], ['tts-button', tts]];
          for (const [name, target] of targets) {
            if (!target) continue;
            const ev = jq._data(target, 'events') || {};
            for (const type of Object.keys(ev)) {
              for (const h of ev[type]) {
                const sel = h.selector || '';
                const src = String(h.handler);
                if (name === 'tts-button' || (sel && (RX.test(sel) || /text_to_speech|tts|playlist/i.test(src)))) {
                  out.push(`[${name} ${type}] ${sel} => ${src.slice(0, 1500)}`);
                }
              }
            }
          }
        } else {
          out.push('jQuery: not found');
        }
      } catch (e) { out.push('jQuery: error ' + e); }
      return out.join('\n').slice(0, 15000);
    }
  });
  return (res && res.result) || '';
}

/* Speed of the AI summary voice: own speed, multiplied by the speed of Inoreader's player if wanted. */
function irtSpeechRate(s, inoRate) {
  const own = Number(s.ttsRate) || 1;
  const ino = s.ttsFollowInoreader ? Number(inoRate) || 1 : 1;
  return Math.min(4, Math.max(0.5, Math.round(own * ino * 100) / 100));
}

function irtFmtRate(rate) {
  return Math.round(Number(rate) * 100) / 100 + '×';
}

/* Splits a text into sentences, spoken one per utterance (pause, previous / next sentence).
   Long sentences are cut: some Chrome voices stop on long utterances. */
function irtSentences(text, max = 220) {
  const parts = String(text).replace(/\s+/g, ' ').trim().split(/(?<=[.!?…])\s+/);
  // Glue very short pieces ("M.", "1.") to the next one.
  const merged = [];
  for (const p of parts) {
    if (merged.length && merged[merged.length - 1].length < 20) merged[merged.length - 1] += ' ' + p;
    else merged.push(p);
  }
  const out = [];
  for (let s of merged) {
    while (s.length > max) {
      let cut = Math.max(s.lastIndexOf('; ', max), s.lastIndexOf(': ', max), s.lastIndexOf(', ', max)) + 1;
      if (cut < 40) cut = s.lastIndexOf(' ', max);
      if (cut < 40) cut = max;
      out.push(s.slice(0, cut).trim());
      s = s.slice(cut).trim();
    }
    if (s) out.push(s);
  }
  return out.filter(Boolean);
}
