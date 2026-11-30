/* Inoreader TTS Helper — popup */
const $ = (id) => document.getElementById(id);

function translatePage() {
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = irtT(el.dataset.i18n); });
}
translatePage();
irtLoadSettings().then((s) => irtInitLang(s.uiLang)).then(translatePage);

chrome.commands.getAll((cmds) => {
  for (const c of cmds) {
    const kbd = document.querySelector(`kbd[data-cmd="${c.name}"]`);
    if (kbd) kbd.textContent = c.shortcut || '';
  }
});

function showError(key) {
  $('msg').textContent = irtT(key);
}

async function send(action) {
  $('msg').textContent = '';
  try {
    const r = await irtSendToTab(null, { type: 'irt', action });
    if (!r || !r.ok) { showError(r && r.error === 'notInoreader' ? 'popupNotInoreader' : 'popupError'); return null; }
    return r;
  } catch (e) {
    $('msg').textContent = String(e);
    return null;
  }
}

for (const action of ['queue', 'queueTranslate', 'play', 'summary']) {
  $(action).addEventListener('click', async () => {
    if (await send(action)) window.close();
  });
}

$('diagnose').addEventListener('click', async () => {
  const r = await send('diagnose');
  if (!r) return;
  let internals = '';
  try { internals = await irtPageInternals(); } catch (e) { internals = 'error: ' + e; }
  $('diag').value = r.text + '\n\n--- Page internals ---\n' + internals;
  $('diag').style.display = 'block';
  $('diag-hint').style.display = 'block';
  $('copy').style.display = 'block';
  $('diag').select();
});

$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('diag').value);
  } catch (e) {
    $('diag').select();
    document.execCommand('copy');
  }
  $('copy').textContent = irtT('popupCopied');
});

$('shortcuts').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
$('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
