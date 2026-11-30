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

function speakNext(session, opts) {
  if (session !== ttsSession) return;
  const chunk = ttsQueue.shift();
  if (!chunk) return;
  chrome.tts.speak(chunk, {
    ...opts,
    enqueue: false,
    onEvent: (e) => {
      if (session !== ttsSession) return;
      if (e.type === 'end') speakNext(session, opts);
      else if (e.type === 'error') { console.warn('[IRT] tts error', e.errorMessage); speakNext(session, opts); }
      else if (e.type === 'interrupted' || e.type === 'cancelled') ttsQueue = [];
    }
  });
}

function stopSpeaking() {
  ttsSession++;
  ttsQueue = [];
  chrome.tts.stop();
}

async function speakToggle({ text, lang, force }) {
  if (((await isSpeaking()) || ttsQueue.length) && !force) {
    stopSpeaking();
    return { ok: true, stopped: true };
  }
  const s = await irtLoadSettings();
  const chunks = irtChunk(text);
  if (!chunks.length) return { ok: false, error: 'empty' };
  stopSpeaking();
  const session = ttsSession;
  const opts = { rate: Number(s.ttsRate) || 1 };
  if (s.ttsVoice) opts.voiceName = s.ttsVoice;
  else if (normLang(lang)) opts.lang = normLang(lang);
  ttsQueue = chunks;
  speakNext(session, opts);
  return { ok: true, started: true, chunks: chunks.length };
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
