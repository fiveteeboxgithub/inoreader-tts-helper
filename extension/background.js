/* Inoreader TTS Helper — service worker: keyboard shortcuts and Chrome TTS for the AI summary. */
importScripts('shared.js');

const COMMAND_ACTIONS = {
  'queue-article': 'queue',
  'play-article': 'play',
  'queue-translate': 'queueTranslate',
  'read-summary': 'summary'
};

chrome.commands.onCommand.addListener(async (command, tab) => {
  const action = COMMAND_ACTIONS[command];
  if (!action) return;
  try {
    await irtSendToTab(tab, { type: 'irt', action });
  } catch (e) {
    console.warn('[IRT] command failed', e);
  }
});

function isSpeaking() {
  return new Promise((resolve) => chrome.tts.isSpeaking(resolve));
}

function normLang(lang) {
  const l = String(lang || '').trim().replace('_', '-');
  return /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(l) ? l : undefined;
}

// Chunks are spoken one after the other (next one on the "end" event): more reliable
// than queuing them all at once with enqueue:true, which some voices ignore.
let ttsSession = 0;
let ttsQueue = [];
let ttsOpts = {};
let ttsSettings = { ...IRT_DEFAULTS };
let ttsInoRate = 1;

// A speed changed while reading (popup, options) applies from the next chunk on.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  for (const [key, c] of Object.entries(changes)) {
    ttsSettings[key] = c.newValue === undefined ? IRT_DEFAULTS[key] : c.newValue;
  }
});

function speakNext(session) {
  if (session !== ttsSession) return;
  const chunk = ttsQueue.shift();
  if (!chunk) return;
  chrome.tts.speak(chunk, {
    ...ttsOpts,
    rate: irtSpeechRate(ttsSettings, ttsInoRate),
    enqueue: false,
    onEvent: (e) => {
      if (session !== ttsSession) return;
      if (e.type === 'end') speakNext(session);
      else if (e.type === 'error') { console.warn('[IRT] tts error', e.errorMessage); speakNext(session); }
      else if (e.type === 'interrupted' || e.type === 'cancelled') ttsQueue = [];
    }
  });
}

function stopSpeaking() {
  ttsSession++;
  ttsQueue = [];
  chrome.tts.stop();
}

// inoRate: speed of Inoreader's audio player, read by the content script.
async function speakToggle({ text, lang, force, inoRate }) {
  if (((await isSpeaking()) || ttsQueue.length) && !force) {
    stopSpeaking();
    return { ok: true, stopped: true };
  }
  ttsSettings = await irtLoadSettings();
  const chunks = irtChunk(text);
  if (!chunks.length) return { ok: false, error: 'empty' };
  stopSpeaking();
  const session = ttsSession;
  ttsInoRate = Number(inoRate) || 1;
  ttsOpts = {};
  if (ttsSettings.ttsVoice) ttsOpts.voiceName = ttsSettings.ttsVoice;
  else if (normLang(lang)) ttsOpts.lang = normLang(lang);
  ttsQueue = chunks;
  speakNext(session);
  return { ok: true, started: true, chunks: chunks.length, rate: irtSpeechRate(ttsSettings, ttsInoRate) };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'irt-speak') {
    speakToggle(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg && msg.type === 'irt-stop') {
    stopSpeaking();
    sendResponse({ ok: true });
  }
  if (msg && msg.type === 'irt-msgs' && /^(en|fr)$/.test(msg.lang)) {
    fetch(chrome.runtime.getURL(`_locales/${msg.lang}/messages.json`))
      .then((r) => r.json())
      .then(sendResponse, () => sendResponse(null));
    return true;
  }
  return false;
});
