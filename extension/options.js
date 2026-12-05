/* Inoreader TTS Helper — options page */
const $ = (id) => document.getElementById(id);

function translatePage() {
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = irtT(el.dataset.i18n); });
}
translatePage();
irtLoadSettings().then((s) => irtInitLang(s.uiLang)).then(translatePage);

function fillVoices(selected) {
  chrome.tts.getVoices((voices) => {
    const sel = $('ttsVoice');
    sel.innerHTML = '';
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = irtT('optVoiceDefault');
    sel.append(auto);
    voices
      .slice()
      .sort((a, b) => (a.lang || '').localeCompare(b.lang || '') || a.voiceName.localeCompare(b.voiceName))
      .forEach((v) => {
        const o = document.createElement('option');
        o.value = v.voiceName;
        // Voices that tell Chrome which word they say allow the word-by-word highlight.
        const words = Array.isArray(v.eventTypes) && v.eventTypes.includes('word');
        o.textContent = `${v.voiceName} (${v.lang || '?'})${v.remote ? ' ☁' : ''}${words ? irtT('optVoiceWords') : ''}`;
        sel.append(o);
      });
    sel.value = selected || '';
  });
}

function render(s) {
  for (const [key, def] of Object.entries(IRT_DEFAULTS)) {
    const el = $(key);
    if (!el) continue;
    if (typeof def === 'boolean') el.checked = !!s[key];
    else el.value = s[key];
  }
  fillVoices(s.ttsVoice);
}

function collect() {
  const s = {};
  for (const [key, def] of Object.entries(IRT_DEFAULTS)) {
    const el = $(key);
    if (!el) continue;
    if (typeof def === 'boolean') s[key] = el.checked;
    else if (typeof def === 'number') s[key] = Number(el.value) || def;
    else s[key] = el.value.trim();
  }
  return s;
}

function flash(key) {
  $('status').textContent = irtT(key);
  setTimeout(() => { $('status').textContent = ''; }, 2000);
}

$('save').addEventListener('click', async () => {
  await chrome.storage.sync.set(collect());
  flash('optSaved');
});

$('reset').addEventListener('click', async () => {
  await chrome.storage.sync.set(IRT_DEFAULTS);
  render(IRT_DEFAULTS);
  flash('optSaved');
});

$('test').addEventListener('click', () => {
  const s = collect();
  const opts = { rate: irtSpeechRate(s, 1) };
  if (s.ttsVoice) opts.voiceName = s.ttsVoice;
  else opts.lang = navigator.language;
  chrome.tts.stop();
  chrome.tts.speak(irtT('optTestSentence'), opts);
});

$('shortcuts').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

irtLoadSettings().then(render);
