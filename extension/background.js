/* Inoreader TTS Helper — service worker: keyboard shortcuts and Chrome TTS for the AI summary. */
importScripts('shared.js');

const COMMAND_ACTIONS = {
  'queue-article': 'queue',
  'play-article': 'play',
  'queue-translate': 'queueTranslate',
  'read-summary': 'summary'
};

const TTS_COMMANDS = {
  'tts-prev': 'ttsPrev',
  'tts-toggle': 'ttsToggle',
  'tts-next': 'ttsNext'
};

chrome.commands.onCommand.addListener(async (command, tab) => {
  try {
    if (TTS_COMMANDS[command]) await ttsCommand(TTS_COMMANDS[command], tab);
    else if (COMMAND_ACTIONS[command]) await irtSendToTab(tab, { type: 'irt', action: COMMAND_ACTIONS[command] });
  } catch (e) {
    console.warn('[IRT] command failed', e);
  }
});

function normLang(lang) {
  const l = String(lang || '').trim().replace('_', '-');
  return /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(l) ? l : undefined;
}

/* ---------- AI summary reading ----------
   One sentence per utterance, the next one on the "end" event: allows pause and
   previous / next sentence, and is more reliable than enqueue:true, which some voices ignore.
   Pause stops the voice and "resume" restarts the current sentence: it works with every voice.
   The state is kept in storage.session: Chrome may stop the service worker during a long pause. */

const tts = {
  session: 0,          // bumped on every new utterance / stop: events of older ones are ignored
  sentences: [],
  index: 0,
  state: 'idle',       // idle | speaking | paused
  tabId: null,         // tab that shows the control bar
  opts: {},
  inoRate: 1,          // speed of Inoreader's audio player, read by the content script
  settings: { ...IRT_DEFAULTS }
};

const ttsReady = chrome.storage.session.get('tts').then((r) => {
  if (r && r.tts) Object.assign(tts, r.tts, { state: r.tts.state === 'idle' ? 'idle' : 'paused' });
}).catch(() => {});

// A speed changed while reading (popup, options) applies from the next sentence on.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  for (const [key, c] of Object.entries(changes)) {
    tts.settings[key] = c.newValue === undefined ? IRT_DEFAULTS[key] : c.newValue;
  }
});

function ttsPublic() {
  return { state: tts.state, index: tts.index, total: tts.sentences.length, rate: irtSpeechRate(tts.settings, tts.inoRate) };
}

// The page also gets the sentences: it highlights the one being read in the summary.
function ttsForTab() {
  return { ...ttsPublic(), sentences: tts.sentences };
}

function ttsChanged() {
  const { sentences, index, state, tabId, opts, inoRate } = tts;
  chrome.storage.session.set({ tts: { sentences, index, state, tabId, opts, inoRate } }).catch(() => {});
  if (tabId != null) chrome.tabs.sendMessage(tabId, { type: 'irt-tts', ...ttsForTab() }).catch(() => {});
}

function speakCurrent() {
  const session = ++tts.session;
  const text = tts.sentences[tts.index];
  if (text == null) { stopSpeaking(); return; } // end of the summary
  tts.state = 'speaking';
  ttsChanged();
  chrome.tts.speak(text, {
    ...tts.opts,
    rate: irtSpeechRate(tts.settings, tts.inoRate),
    enqueue: false,
    onEvent: (e) => {
      if (session !== tts.session) return;
      if (e.type === 'word') {
        // Word-by-word highlight in the page: only voices that send word events (see the options).
        if (tts.tabId != null && tts.settings.ttsHighlight === 'word') {
          chrome.tabs.sendMessage(tts.tabId, { type: 'irt-tts-word', index: tts.index, charIndex: e.charIndex, length: e.length || 0 }).catch(() => {});
        }
      } else if (e.type === 'end' || e.type === 'error') {
        if (e.type === 'error') console.warn('[IRT] tts error', e.errorMessage);
        tts.index++;
        speakCurrent();
      } else if (e.type === 'interrupted' || e.type === 'cancelled') {
        stopSpeaking(); // stopped by something else (another extension, the options test…)
      }
    }
  });
}

function stopSpeaking() {
  tts.session++;
  chrome.tts.stop();
  tts.state = 'idle';
  ttsChanged();
}

function pauseSpeaking() {
  tts.session++;
  chrome.tts.stop();
  tts.state = 'paused';
  ttsChanged();
}

// Starts reading `text`, or stops the current reading (the summary button toggles).
async function speakToggle({ text, lang, force, inoRate }, tab) {
  await ttsReady;
  if (tts.state !== 'idle' && !force) {
    stopSpeaking();
    return { ok: true, stopped: true };
  }
  const sentences = irtSentences(text);
  if (!sentences.length) return { ok: false, error: 'empty' };
  tts.settings = await irtLoadSettings();
  tts.sentences = sentences;
  tts.index = 0;
  tts.tabId = tab ? tab.id : null;
  tts.inoRate = Number(inoRate) || 1;
  tts.opts = {};
  if (tts.settings.ttsVoice) tts.opts.voiceName = tts.settings.ttsVoice;
  else if (normLang(lang)) tts.opts.lang = normLang(lang);
  speakCurrent();
  return { ok: true, started: true, ...ttsPublic() };
}

// cmd: ttsPrev | ttsToggle (pause / resume) | ttsNext | ttsStop | ttsGoto (sentence `index`, clicked in the page)
async function ttsCommand(cmd, tab, index) {
  await ttsReady;
  if (tts.state === 'idle') {
    // Nothing to pause or resume: read the summary of the open article.
    if (cmd === 'ttsToggle') return irtSendToTab(tab || null, { type: 'irt', action: 'summary' });
    return { ok: false, error: 'idle' };
  }
  tts.settings = await irtLoadSettings();
  if (cmd === 'ttsStop') stopSpeaking();
  else if (cmd === 'ttsToggle') { if (tts.state === 'speaking') pauseSpeaking(); else speakCurrent(); }
  else if (cmd === 'ttsPrev') { tts.index = Math.max(0, tts.index - 1); speakCurrent(); }
  else if (cmd === 'ttsNext') { tts.index++; speakCurrent(); } // past the last sentence: end
  else if (cmd === 'ttsGoto') {
    const i = Math.floor(Number(index));
    if (!(i >= 0 && i < tts.sentences.length)) return { ok: false, error: 'range' };
    tts.index = i;
    speakCurrent();
  }
  return { ok: true, ...ttsPublic() };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const reply = (p) => p.then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
  if (msg && msg.type === 'irt-speak') { reply(speakToggle(msg, sender.tab)); return true; }
  if (msg && msg.type === 'irt-tts-cmd') { reply(ttsCommand(msg.cmd, sender.tab, msg.index)); return true; }
  if (msg && msg.type === 'irt-tts-get') {
    // A reloaded page shows the control bar again.
    reply(ttsReady.then(() => (sender.tab && sender.tab.id === tts.tabId ? ttsForTab() : null)));
    return true;
  }
  if (msg && msg.type === 'irt-msgs' && /^(en|fr)$/.test(msg.lang)) {
    fetch(chrome.runtime.getURL(`_locales/${msg.lang}/messages.json`))
      .then((r) => r.json())
      .then(sendResponse, () => sendResponse(null));
    return true;
  }
  return false;
});
